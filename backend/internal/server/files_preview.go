package server

import (
	"io"
	"net/http"
	"path"
	"strings"

	"maru/backend/internal/api"
	"maru/backend/internal/auth"
)

// previewTypes는 미리보기가 그 형식으로 보내는 확장자(소문자, 점 없이)다. 브라우저가 그대로 그리거나 재생하는
// 형식만 둔다. 여기에 없는 파일은 text/plain으로 보낸다(뷰어가 텍스트로 보일 파일만 요청한다).
var previewTypes = map[string]string{
	"jpg":  "image/jpeg",
	"jpeg": "image/jpeg",
	"png":  "image/png",
	"gif":  "image/gif",
	"webp": "image/webp",
	"avif": "image/avif",
	"bmp":  "image/bmp",
	"ico":  "image/x-icon",
	"svg":  "image/svg+xml",
	"mp4":  "video/mp4",
	"m4v":  "video/mp4",
	"webm": "video/webm",
	"ogv":  "video/ogg",
	"mov":  "video/quicktime",
	"mp3":  "audio/mpeg",
	"m4a":  "audio/mp4",
	"aac":  "audio/aac",
	"oga":  "audio/ogg",
	"ogg":  "audio/ogg",
	"opus": "audio/ogg",
	"wav":  "audio/wav",
	"flac": "audio/flac",
	"pdf":  "application/pdf",
}

// pdfCSP는 PDF 미리보기의 CSP다. 브라우저 내장 PDF 뷰어는 sandbox 문서에서 열리지 않으므로 sandbox를 빼고,
// 하위 자원을 막고 대시보드 안의 iframe에서만 열리게 한다.
const pdfCSP = "default-src 'none'; frame-ancestors 'self'"

// textPlain은 텍스트로 보내는 형식이다.
const textPlain = "text/plain; charset=utf-8"

// 사용자가 고른 미리보기 형식(as). 프런트의 PreviewKind와 같다. 비면 확장자로 정한다.
const (
	previewAsImage = "image"
	previewAsVideo = "video"
	previewAsAudio = "audio"
	previewAsPDF   = "pdf"
	previewAsText  = "text"
)

// sniffLen은 고른 형식의 세부 형식을 내용으로 정할 때 읽는 앞부분의 크기다(http.DetectContentType이 보는 양).
const sniffLen = 512

// sniffTypes는 고른 형식마다 내용으로 찾은 형식(http.DetectContentType)을 보낼 형식으로 바꾸는 표다. 표에 없는
// 결과는 sniffFallback이다. 보내는 형식은 늘 이 두 표와 previewTypes의 고정 값뿐이다.
var sniffTypes = map[string]map[string]string{
	previewAsImage: {
		"image/png": "image/png", "image/jpeg": "image/jpeg", "image/gif": "image/gif",
		"image/webp": "image/webp", "image/bmp": "image/bmp", "image/x-icon": "image/x-icon",
	},
	previewAsVideo: {
		"video/mp4": "video/mp4", "video/webm": "video/webm", "application/ogg": "video/ogg",
	},
	previewAsAudio: {
		"audio/mpeg": "audio/mpeg", "audio/wave": "audio/wav", "audio/aiff": "audio/aiff",
		"application/ogg": "audio/ogg", "video/mp4": "audio/mp4", "video/webm": "audio/webm",
	},
}

// sniffFallback은 내용으로 세부 형식을 찾지 못했을 때 보내는 형식이다. 브라우저의 이미지 해독기와 재생기는 세부
// 형식보다 내용을 보고 열지만, 종류(image/·video/·audio/)가 다르면 열지 않는 브라우저가 있어 종류만 맞춘다.
var sniffFallback = map[string]string{
	previewAsImage: "image/jpeg",
	previewAsVideo: "video/mp4",
	previewAsAudio: "audio/mpeg",
}

// validPreviewAs는 as가 받을 수 있는 값인지다.
func validPreviewAs(as string) bool {
	switch as {
	case "", previewAsImage, previewAsVideo, previewAsAudio, previewAsPDF, previewAsText:
		return true
	}
	return false
}

// previewExt는 이름의 확장자(소문자, 점 없이)다. 점으로 시작하는 숨김 파일 이름 자체는 확장자로 보지 않는다.
func previewExt(name string) string {
	if i := strings.LastIndexByte(name, '.'); i > 0 {
		return strings.ToLower(name[i+1:])
	}
	return ""
}

// previewType은 as로 보낼 형식이다. sniff가 false면 확장자로 정할 수 없어 내용(sniffPreviewType)으로 정해야 한다.
// as가 비면 확장자 허용 목록에서 정하고 목록 밖은 텍스트다.
func previewType(name, as string) (ct string, sniff bool) {
	ct, ok := previewTypes[previewExt(name)]
	switch as {
	case "":
		if !ok {
			ct = textPlain
		}
		return ct, false
	case previewAsPDF:
		return "application/pdf", false
	case previewAsText:
		return textPlain, false
	}
	// 이미지·동영상·오디오: 확장자의 형식이 고른 종류면 그대로 쓴다.
	if ok && strings.HasPrefix(ct, as+"/") {
		return ct, false
	}
	return "", true
}

// sniffPreviewType은 앞부분 head로 정한 as의 형식이다.
func sniffPreviewType(as string, head []byte) string {
	if ct, ok := sniffTypes[as][http.DetectContentType(head)]; ok {
		return ct
	}
	return sniffFallback[as]
}

// previewHeaders는 형식 ct로 보내는 미리보기 머리다. 브라우저가 형식을 짐작하지 않게 한다(nosniff).
func previewHeaders(p, ct string) fileHeaders {
	csp := sandboxCSP
	if ct == "application/pdf" {
		csp = pdfCSP
	}
	return fileHeaders{contentType: ct, disposition: contentDisposition("inline", path.Base(p)), csp: csp}
}

// filesPreview는 파일 내용을 브라우저가 그리는 형식으로 보낸다(뷰어 창의 이미지·동영상·오디오·PDF·텍스트).
// 내려받기와 같은 범위·If-Range를 받는다. SVG·HTML 같은 형식도 sandbox CSP라 스크립트가 돌지 않고, 허용 목록에
// 없는 파일은 text/plain이다.
//
// as(image, video, audio, pdf, text)는 사용자가 고른 형식이다(연결 프로그램). 확장자로 그 종류의 세부 형식을 알 수
// 없으면 앞 512바이트를 읽어 고정 표(sniffTypes) 안에서 정한다. 보내는 형식은 고른 종류를 벗어나지 않으며, PDF를
// 고르면 PDF CSP다(브라우저는 application/pdf를 PDF 뷰어로만 연다).
func (h *handler) filesPreview(w http.ResponseWriter, r *http.Request, s auth.Session, ticket string) {
	query := r.URL.Query()
	p, as := query.Get("path"), query.Get("as")
	if !validPreviewAs(as) {
		writeError(w, http.StatusBadRequest, api.ErrBadRequest, "unknown preview format")
		return
	}
	if !h.allowedPath(w, r, s, ticket, p) {
		return
	}
	ct, sniff := previewType(path.Base(p), as)
	if sniff {
		_, body, err := h.Helper.Read(r.Context(), ticket, p, 0, sniffLen)
		if err != nil {
			h.writeFilesError(w, s, err)
			return
		}
		head, err := io.ReadAll(io.LimitReader(body, sniffLen))
		body.Close()
		if err != nil {
			h.writeFilesError(w, s, err)
			return
		}
		ct = sniffPreviewType(as, head)
	}
	h.serveFile(w, r, s, ticket, p, previewHeaders(p, ct))
}
