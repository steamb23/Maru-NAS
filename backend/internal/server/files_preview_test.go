package server

import (
	"net/http"
	"strings"
	"testing"

	"maru/backend/internal/api"
	"maru/backend/internal/omv/omvfake"
)

func TestPreviewType(t *testing.T) {
	for _, c := range []struct {
		name, as, ct string
		sniff        bool
	}{
		{"사진.JPG", "", "image/jpeg", false},
		{"그림.svg", "", "image/svg+xml", false},
		{"영상.mp4", "", "video/mp4", false},
		{"노래.flac", "", "audio/flac", false},
		{"문서.pdf", "", "application/pdf", false},
		// 목록에 없는 형식(HTML 포함)과 확장자 없는 파일은 텍스트다.
		{"page.html", "", textPlain, false},
		{"Makefile", "", textPlain, false},
		{".bashrc", "", textPlain, false},
		// 고른 형식: 확장자가 그 종류면 그대로, 아니면 내용으로 정한다.
		{"사진.png", "image", "image/png", false},
		{"사진", "image", "", true},
		{"사진.mp4", "image", "", true},
		{"노래.mp4", "audio", "", true},
		{"노래.ogg", "audio", "audio/ogg", false},
		{"영상.bin", "video", "", true},
		{"README", "pdf", "application/pdf", false},
		{"그림.svg", "text", textPlain, false},
		{"사진.png", "text", textPlain, false},
	} {
		ct, sniff := previewType(c.name, c.as)
		if ct != c.ct || sniff != c.sniff {
			t.Errorf("%s as %q = %q %v, want %q %v", c.name, c.as, ct, sniff, c.ct, c.sniff)
		}
	}
	for _, as := range []string{"", "image", "video", "audio", "pdf", "text"} {
		if !validPreviewAs(as) {
			t.Errorf("valid %q", as)
		}
	}
	for _, as := range []string{"IMAGE", "html", "image/png", " text"} {
		if validPreviewAs(as) {
			t.Errorf("invalid %q", as)
		}
	}
}

func TestSniffPreviewType(t *testing.T) {
	png := []byte("\x89PNG\r\n\x1a\n....")
	ogg := []byte("OggS\x00........")
	html := []byte("<!DOCTYPE html><script>alert(1)</script>")
	for _, c := range []struct {
		as   string
		head []byte
		ct   string
	}{
		{"image", png, "image/png"},
		{"image", []byte("\xff\xd8\xff\xe0"), "image/jpeg"},
		// 찾은 형식이 고른 종류가 아니면(HTML 포함) 그 종류의 대체 형식이다.
		{"image", html, "image/jpeg"},
		{"image", []byte("<svg xmlns='http://www.w3.org/2000/svg'/>"), "image/jpeg"},
		{"video", ogg, "video/ogg"},
		{"video", png, "video/mp4"},
		{"audio", ogg, "audio/ogg"},
		{"audio", []byte("ID3\x03........"), "audio/mpeg"},
		{"audio", html, "audio/mpeg"},
		{"audio", nil, "audio/mpeg"},
	} {
		if got := sniffPreviewType(c.as, c.head); got != c.ct {
			t.Errorf("%s %q = %q, want %q", c.as, c.head, got, c.ct)
		}
	}
}

func TestPreviewHeaders(t *testing.T) {
	h := previewHeaders("/srv/a/사진", "image/png")
	if h.contentType != "image/png" || h.csp != sandboxCSP || !strings.HasPrefix(h.disposition, "inline; ") {
		t.Errorf("image: %+v", h)
	}
	if h := previewHeaders("/srv/a/README", "application/pdf"); h.csp != pdfCSP {
		t.Errorf("pdf: %+v", h)
	}
	if !strings.Contains(sandboxCSP, "sandbox") || strings.Contains(pdfCSP, "sandbox") || !strings.Contains(pdfCSP, "frame-ancestors 'self'") {
		t.Fatal("csp")
	}
}

func TestFilesPreview(t *testing.T) {
	e := newFilesEnv(t, envOptions{})
	e.shares(omvfake.Version85)
	img := e.file("media/그림.png", "\x89PNG fake")
	txt := e.file("media/읽어 주세요.md", "# 제목\n본문")
	admin := e.browser()
	admin.login("admin", "admin")
	decode[api.FilesSettings](t, admin.do(http.MethodPost, "/api/site/files/refresh", struct{}{}))
	b := e.browser()
	wantStatus(t, b.do(http.MethodGet, "/api/files/preview?path="+q(img), nil), http.StatusUnauthorized)
	b.login("user", "user")

	rec := b.do(http.MethodGet, "/api/files/preview?path="+q(img), nil)
	wantStatus(t, rec, http.StatusOK)
	h := rec.Result().Header
	if rec.Body.String() != "\x89PNG fake" || h.Get("Content-Type") != "image/png" || h.Get("X-Content-Type-Options") != "nosniff" ||
		h.Get("Content-Security-Policy") != sandboxCSP || !strings.HasPrefix(h.Get("Content-Disposition"), "inline; ") ||
		h.Get("Accept-Ranges") != "bytes" {
		t.Fatalf("headers = %v", h)
	}

	// 텍스트는 앞부분만 범위로 받는다.
	req, _ := http.NewRequest(http.MethodGet, "/api/files/preview?path="+q(txt), nil)
	req.Header.Set("Range", "bytes=0-1")
	rec = b.send(req)
	wantStatus(t, rec, http.StatusPartialContent)
	if rec.Body.String() != "# " || rec.Result().Header.Get("Content-Type") != "text/plain; charset=utf-8" {
		t.Fatalf("text range = %q %v", rec.Body.String(), rec.Result().Header)
	}

	// 고른 형식: 확장자 없는 PNG를 이미지로, PNG를 텍스트로, 텍스트를 PDF로 보낸다.
	raw := e.file("media/사진", "\x89PNG\r\n\x1a\nfake")
	for _, c := range []struct{ path, as, ct, csp string }{
		{raw, "image", "image/png", sandboxCSP},
		{raw, "audio", "audio/mpeg", sandboxCSP},
		{img, "image", "image/png", sandboxCSP},
		{img, "text", "text/plain; charset=utf-8", sandboxCSP},
		{txt, "pdf", "application/pdf", pdfCSP},
	} {
		rec := b.do(http.MethodGet, "/api/files/preview?path="+q(c.path)+"&as="+c.as, nil)
		wantStatus(t, rec, http.StatusOK)
		h := rec.Result().Header
		if h.Get("Content-Type") != c.ct || h.Get("Content-Security-Policy") != c.csp || h.Get("X-Content-Type-Options") != "nosniff" {
			t.Errorf("%s as %s: %v", c.path, c.as, h)
		}
	}
	// 내용으로 형식을 정해도 범위 요청은 그대로다.
	req, _ = http.NewRequest(http.MethodGet, "/api/files/preview?path="+q(raw)+"&as=image", nil)
	req.Header.Set("Range", "bytes=1-3")
	rec = b.send(req)
	wantStatus(t, rec, http.StatusPartialContent)
	if rec.Body.String() != "PNG" || rec.Result().Header.Get("Content-Type") != "image/png" {
		t.Fatalf("sniffed range = %q %v", rec.Body.String(), rec.Result().Header)
	}
	wantStatus(t, b.do(http.MethodGet, "/api/files/preview?path="+q(raw)+"&as=html", nil), http.StatusBadRequest)
	wantStatus(t, b.do(http.MethodGet, "/api/files/preview?path="+q(e.disk+"/media/없음")+"&as=image", nil), http.StatusNotFound)

	wantStatus(t, b.do(http.MethodGet, "/api/files/preview?path="+q(e.disk+"/media"), nil), http.StatusBadRequest)
	wantStatus(t, b.do(http.MethodGet, "/api/files/preview?path="+q("/etc/passwd"), nil), http.StatusForbidden)
}
