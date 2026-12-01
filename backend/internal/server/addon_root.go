package server

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/netip"
	"slices"
	"strconv"
	"time"

	"maru/backend/internal/addons"
	"maru/backend/internal/api"
	"maru/backend/internal/auth"
	"maru/backend/internal/helper/proto"
)

// rootCaller는 내장 애드온 조작이 manifest의 root에 밝힌 권한 도우미 root 연산을 요청한 세션으로 부른다
// (addons.RootCaller). 도우미 티켓은 이 안에만 있고 애드온에 넘기지 않는다.
type rootCaller struct {
	h       *handler
	s       auth.Session
	addon   string
	allowed []string
}

func (c rootCaller) Run(ctx context.Context, action string, params, out any) error {
	if !slices.Contains(c.allowed, action) {
		log.Printf("addon %s: root action not declared: %s", c.addon, action)
		return fmt.Errorf("root %s: %w", action, addons.ErrRootNotDeclared)
	}
	switch {
	case c.h.Helper == nil:
		return &addons.ActionError{Status: http.StatusServiceUnavailable, Code: api.ErrHelperUnavailable, Message: "privileged helper is not configured"}
	case c.s.HelperTicket == "":
		return &addons.ActionError{Status: http.StatusConflict, Code: api.ErrHelperReauth, Message: "no helper session, log in again"}
	}
	err := c.h.Helper.RunRoot(ctx, c.s.HelperTicket, action, params, out)
	if err == nil {
		return nil
	}
	return c.h.helperActionError(c.s, err)
}

// helperActionError는 도우미 오류를 조작의 *addons.ActionError로 바꾼다(writeHelperError와 같은 상태·코드).
func (h *handler) helperActionError(s auth.Session, err error) error {
	var pe *proto.Error
	if !errors.As(err, &pe) {
		log.Printf("helper: user=%q: %v", s.Username, err)
		return &addons.ActionError{Status: http.StatusServiceUnavailable, Code: api.ErrHelperUnavailable, Message: "privileged helper is unavailable"}
	}
	ae := func(status int, code, msg string) error {
		return &addons.ActionError{Status: status, Code: code, Message: msg}
	}
	switch pe.Code {
	case proto.CodeTicketInvalid:
		h.markHelperLost(s)
		return ae(http.StatusConflict, api.ErrHelperReauth, "helper session expired, log in again")
	case proto.CodeElevationNotAllowed, proto.CodeAccountNotAllowed:
		return ae(http.StatusForbidden, api.ErrElevationNotAllowed, "this account cannot elevate")
	case proto.CodeElevationRequired:
		return ae(http.StatusForbidden, api.ErrElevationRequired, "elevation required")
	case proto.CodeRateLimited:
		return &addons.ActionError{Status: http.StatusTooManyRequests, Code: api.ErrRateLimited,
			Message: "rate limited, retry after " + strconv.Itoa(pe.RetryAfter) + "s"}
	case proto.CodeBusy:
		return ae(http.StatusTooManyRequests, api.ErrHelperBusy, "the privileged helper is busy")
	case proto.CodeBadRequest:
		return ae(http.StatusBadRequest, api.ErrBadRequest, "the privileged helper rejected the request")
	case proto.CodeTailscaleUnavailable:
		return ae(http.StatusServiceUnavailable, api.ErrTailscaleUnavailable, "tailscale is not available")
	case proto.CodeTailscaleFailed:
		return ae(http.StatusBadGateway, api.ErrTailscaleFailed, "tailscale rejected the change")
	case proto.CodeTailscaleManual:
		return ae(http.StatusConflict, api.ErrTailscaleManual, "log in with tailscale up over SSH")
	case proto.CodeTimeout:
		return ae(http.StatusGatewayTimeout, api.ErrActionTimeout, "the privileged operation timed out")
	}
	log.Printf("helper: user=%q: %s", s.Username, pe.Code)
	return ae(http.StatusServiceUnavailable, api.ErrHelperUnavailable, "privileged helper failed")
}

// viaTailnet은 요청한 클라이언트 IP(믿는 프록시 헤더 기준)가 Tailscale 기기 주소인지다.
func viaTailnet(r *http.Request) bool {
	ip, err := netip.ParseAddr(clientIP(r))
	return err == nil && proto.IsTailscaleIP(ip)
}

// rootActionTimeout은 root 연산을 부르는 조작이 기다리는 최소 시간이다. 도우미 클라이언트의 시간 제한보다 길어야
// 조작이 먼저 끝나 결과를 잃지 않는다.
const rootActionTimeout = 70 * time.Second
