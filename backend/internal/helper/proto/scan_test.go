package proto

import (
	"bytes"
	"errors"
	"io"
	"strings"
	"testing"
)

func TestStream(t *testing.T) {
	var b bytes.Buffer
	w := NewStreamWriter(&b)
	big := strings.Repeat("x", maxStreamChunk+10)
	io.WriteString(w, "처음")
	w.KeepAlive()
	io.WriteString(w, big)
	w.End(Response{OK: true})
	full := b.Bytes()

	for _, relay := range []bool{false, true} {
		src := bytes.NewReader(full)
		if relay {
			var out bytes.Buffer
			if err := RelayStream(&out, src); err != nil || !bytes.Equal(out.Bytes(), full) {
				t.Fatalf("relay: %v", err)
			}
			src = bytes.NewReader(out.Bytes())
		}
		got, err := io.ReadAll(NewStreamReader(src))
		if err != nil || string(got) != "처음"+big {
			t.Fatalf("read: %v, %d bytes", err, len(got))
		}
	}
	// 끝 신호와 마지막 응답이 오기 전에 끊기면 언제나 끊긴 것으로 안다.
	for _, cut := range []int{0, 3, 8, 20, len(full) - 1} {
		if _, err := io.ReadAll(NewStreamReader(bytes.NewReader(full[:cut]))); !errors.Is(err, io.ErrUnexpectedEOF) {
			t.Errorf("cut %d: %v", cut, err)
		}
		if err := RelayStream(io.Discard, bytes.NewReader(full[:cut])); !errors.Is(err, io.ErrUnexpectedEOF) {
			t.Errorf("relay cut %d: %v", cut, err)
		}
	}

	b.Reset()
	w.End(Fail(NewError(CodeScanFailed)))
	if _, err := io.ReadAll(NewStreamReader(bytes.NewReader(b.Bytes()))); CodeOf(err) != CodeScanFailed {
		t.Errorf("final error = %v", err)
	}
	if err := RelayStream(io.Discard, &b); CodeOf(err) != CodeScanFailed {
		t.Errorf("relayed error = %v", err)
	}
}
