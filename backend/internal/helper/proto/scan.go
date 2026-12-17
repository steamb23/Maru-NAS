package proto

import (
	"encoding/binary"
	"errors"
	"io"
	"sync"
)

// ScanParams는 fs.scan의 인자다. Path는 기준 디렉터리(홈, /srv 아래 마운트 지점) 자신이거나 그 안의 폴더다.
type ScanParams struct {
	Path string `json:"path"`
}

// DiskScanParams는 disk.scan의 인자다. 무엇을 빼고 훑을지는 받지 않고 실행하는 쪽이 마운트 목록으로 정한다.
type DiskScanParams struct {
	// Disk는 시스템 디스크("/")나 /srv 아래 마운트 지점이다. 감사 로그에는 이 값만 남는다.
	Disk string `json:"disk"`
	// Dir은 그 디스크 안에서 훑을 폴더의 절대 경로다. 비우면 디스크 전체다.
	Dir string `json:"dir,omitempty"`
}

// 스트림. 길이를 미리 알 수 없는 본문(ncdu 출력)을 조각으로 보낸다. 조각마다 4바이트 big-endian 길이를 앞에 두고, 길이
// 0은 아직 살아 있다는 신호, streamEnd는 끝이라는 신호다. 끝 뒤에는 마지막 응답(Response)이 온다. 연결이 중간에 끊긴
// 것과 끝까지 온 것을 받는 쪽이 구분할 수 있어야, 잘린 결과를 온전한 결과로 저장하지 않는다.
const (
	streamEnd = 0xFFFFFFFF
	// maxStreamChunk는 조각 하나의 최대 크기다.
	maxStreamChunk = 1 << 20
)

// StreamWriter는 스트림을 쓴다. Write와 KeepAlive는 서로 다른 고루틴에서 불러도 된다.
type StreamWriter struct {
	w  io.Writer
	mu sync.Mutex
}

// NewStreamWriter는 w에 쓰는 StreamWriter다.
func NewStreamWriter(w io.Writer) *StreamWriter { return &StreamWriter{w: w} }

func (s *StreamWriter) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	n := 0
	for len(p) > 0 {
		c := p[:min(len(p), maxStreamChunk)]
		buf := make([]byte, 4+len(c))
		binary.BigEndian.PutUint32(buf, uint32(len(c)))
		copy(buf[4:], c)
		if _, err := s.w.Write(buf); err != nil {
			return n, err
		}
		n += len(c)
		p = p[len(c):]
	}
	return n, nil
}

// KeepAlive는 보낼 내용이 없는 동안 살아 있다고 알린다.
func (s *StreamWriter) KeepAlive() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.w.Write([]byte{0, 0, 0, 0})
	return err
}

// End는 스트림을 끝내고 마지막 응답을 보낸다. 그 뒤로는 쓰지 않는다.
func (s *StreamWriter) End(resp Response) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := s.w.Write([]byte{0xFF, 0xFF, 0xFF, 0xFF}); err != nil {
		return err
	}
	return WriteResponse(s.w, resp)
}

// StreamReader는 스트림을 읽는 io.Reader다. 끝까지 왔고 마지막 응답이 성공이면 io.EOF, 실패면 그 *Error, 중간에 끊기면
// io.ErrUnexpectedEOF(또는 읽기 오류)다.
type StreamReader struct {
	r    io.Reader
	left int
	err  error
}

// NewStreamReader는 첫 응답 뒤의 r을 읽는다.
func NewStreamReader(r io.Reader) *StreamReader { return &StreamReader{r: r} }

func (s *StreamReader) Read(p []byte) (int, error) {
	if len(p) == 0 {
		return 0, nil
	}
	for s.err == nil && s.left == 0 {
		var head [4]byte
		if _, err := io.ReadFull(s.r, head[:]); err != nil {
			s.err = cut(err)
			break
		}
		switch n := binary.BigEndian.Uint32(head[:]); {
		case n == streamEnd:
			resp, err := ReadResponse(s.r)
			if err != nil {
				s.err = cut(err)
			} else if s.err = resp.Err(); s.err == nil {
				s.err = io.EOF
			}
		case n > maxStreamChunk:
			s.err = errors.New("helper: invalid stream chunk")
		default:
			s.left = int(n)
		}
	}
	if s.err != nil {
		return 0, s.err
	}
	n, err := s.r.Read(p[:min(len(p), s.left)])
	s.left -= n
	if err != nil {
		s.err = cut(err)
		if n > 0 {
			return n, nil
		}
		return 0, s.err
	}
	return n, nil
}

// cut은 스트림이 끝나기 전의 EOF를 중간에 끊긴 것으로 바꾼다.
func cut(err error) error {
	if errors.Is(err, io.EOF) {
		return io.ErrUnexpectedEOF
	}
	return err
}

// RelayStream은 src의 스트림(첫 응답 뒤)을 마지막 응답까지 dst에 그대로 전달한다. 마지막 응답이 실패면 그 *Error,
// src가 중간에 끊기면 그 읽기 오류, dst에 쓰지 못하면 CodeCanceled다. 살아 있다는 신호도 전달한다.
func RelayStream(dst io.Writer, src io.Reader) error {
	canceled := NewError(CodeCanceled)
	buf := make([]byte, 64<<10)
	for {
		var head [4]byte
		if _, err := io.ReadFull(src, head[:]); err != nil {
			return cut(err)
		}
		n := binary.BigEndian.Uint32(head[:])
		if n == streamEnd {
			resp, err := ReadResponse(src)
			if err != nil {
				return cut(err)
			}
			if NewStreamWriter(dst).End(resp) != nil {
				return canceled
			}
			return resp.Err()
		}
		if n > maxStreamChunk {
			return errors.New("helper: invalid stream chunk")
		}
		if _, err := dst.Write(head[:]); err != nil {
			return canceled
		}
		for left := int(n); left > 0; {
			m, err := io.ReadFull(src, buf[:min(left, len(buf))])
			if err != nil {
				return cut(err)
			}
			if _, err := dst.Write(buf[:m]); err != nil {
				return canceled
			}
			left -= m
		}
	}
}
