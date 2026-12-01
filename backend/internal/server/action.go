package server

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"sync"

	"maru/backend/internal/addons"
	"maru/backend/internal/api"
	"maru/backend/internal/auth"
)

// maxActionBodyBytes는 조작 요청 본문의 최대 크기다.
const maxActionBodyBytes = 4 << 10

// addonAction은 애드온 조작 하나를 실행한다(POST /api/addons/{id}/actions/{action}). 성공하면 Run은 204,
// 결과를 돌려주는 Query는 그 결과를 JSON 200으로 답한다.
//
// capability(역할, 플러그인)와 조작의 admin 조건을 먼저 확인하고, 같은 (애드온, 대상)에 진행 중인
// 조작이 있으면 거절한다(주기 조작 Action.Polled는 잠그지 않는다). 조작은 브라우저 연결이 끊겨도 Timeout까지 계속
// 기다린다. OMV 쪽 작업은 어차피 계속 돌므로, 끝날 때까지 진행 중 표시를 유지해 같은 조작이 겹치지 않게 하기 위해서다.
func (h *handler) addonAction(w http.ResponseWriter, r *http.Request, s auth.Session) {
	id, name := r.PathValue("id"), r.PathValue("action")
	reg := h.addons()
	a, ok := reg.Get(id)
	decl, act, found := reg.ActionDecl(id, name)
	if !ok || !found {
		writeJSON(w, http.StatusNotFound, api.ErrorResponse{Error: "not found"})
		return
	}
	if a.Kind == addons.KindPackage {
		h.packageAction(w, r, s, a, decl)
		return
	}
	var req api.ActionRequest
	// 본문 상한은 조작이 받는 입력만큼 늘린다(Action.Input). 입력을 받지 않는 조작은 대상만 담긴 작은 본문이다.
	if !decodeJSONLimit(w, r, &req, maxActionBodyBytes+int64(act.Input)) {
		return
	}
	// 내장 조작은 입력을 받겠다고 밝힌 것(Action.Input)만 입력을 받고, 그 입력은 JSON 객체여야 한다. 나머지는 대상만 받고
	// OMV 파라미터를 스스로 만든다.
	if req.Input != nil && (act.Input == 0 || len(req.Input) > act.Input || !isJSONObject(req.Input)) {
		writeError(w, http.StatusBadRequest, api.ErrBadRequest, "invalid action input")
		return
	}
	if c := addons.Capability(a, h.Plugins.Plugins(), s.Admin); !c.Available {
		writeError(w, http.StatusForbidden, c.Reason, "addon is not available")
		return
	}
	if decl.Admin && !s.Admin {
		writeError(w, http.StatusForbidden, api.ErrAdminRequired, "action requires an administrator")
		return
	}

	// 주기 조작(Polled)은 결과를 세션 사이에 함께 쓰는 읽기라 잠그지 않는다. 같은 빈 대상을 쓰는 새로 고침·지우기가
	// 몇 초마다 409를 받지 않게 하기 위해서다.
	if !act.Polled {
		key := id + "\x00" + req.Target
		if !h.actions.start(key) {
			writeError(w, http.StatusConflict, api.ErrActionBusy, "action already in progress")
			return
		}
		defer h.actions.done(key)
	}

	timeout := act.Timeout
	if timeout <= 0 {
		timeout = addons.DefaultActionTimeout
	}
	// root 연산을 쓰는 애드온의 조작은 도우미의 시간 제한보다 길게 기다려 결과를 잃지 않는다.
	if len(a.Manifest.Root) > 0 {
		timeout = max(timeout, rootActionTimeout)
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), timeout)
	defer cancel()
	caller := &rpcCaller{h: h, s: s, addon: id, clientIP: clientIP(r), writes: true}
	areq := addons.ActionRequest{Admin: s.Admin, Target: req.Target, Input: req.Input, RPC: caller, Jobs: jobStarter{h, s, caller},
		ViaTailnet: viaTailnet(r)}
	if len(a.Manifest.Root) > 0 {
		areq.Root = rootCaller{h: h, s: s, addon: id, allowed: a.Manifest.Root}
	}
	var (
		out any
		err error
	)
	if act.Query != nil {
		out, err = act.Query(ctx, areq)
	} else {
		err = act.Run(ctx, areq)
	}

	result, ae := actionOutcome(ctx, err, caller)
	// 대상은 브라우저가 보낸 값이므로 %q로 남긴다(로그 줄 바꿈 주입 방지). 주기 조작은 몇 초마다 불리므로 실패만 남긴다.
	if !act.Polled || result != "ok" {
		log.Printf("action: user=%q addon=%s action=%s target=%q result=%s", s.Username, id, name, req.Target, result)
	}
	if err != nil {
		log.Printf("action %s/%s: %v", id, name, err)
	}
	if result == "ok" {
		w.Header().Set("Cache-Control", "no-store")
		if act.Query != nil {
			writeJSON(w, http.StatusOK, out)
			return
		}
		w.WriteHeader(http.StatusNoContent)
		return
	}
	h.writeActionFailure(w, r, s, result, ae)
}

// actionOutcome은 조작(애드온 조작, 프로필 저장)의 결과를 로그·응답에 쓸 이름으로 정한다.
// 성공이면 "ok", ActionError면 그 코드(ae에 담김), 나머지는 api 오류 코드 또는 "unauthorized"·"error"다.
func actionOutcome(ctx context.Context, err error, caller *rpcCaller) (string, *addons.ActionError) {
	var ae *addons.ActionError
	switch {
	case caller.unauthorized.Load():
		return "unauthorized", nil
	case err == nil:
		return "ok", nil
	case errors.As(err, &ae):
		return ae.Code, ae
	case errors.Is(err, addons.ErrInvalidTarget):
		return api.ErrBadRequest, nil
	case errors.Is(err, addons.ErrActionTimeout), errors.Is(ctx.Err(), context.DeadlineExceeded):
		return api.ErrActionTimeout, nil
	case errors.Is(err, addons.ErrActionFailed):
		return api.ErrActionFailed, nil
	case caller.failed.Load():
		return api.ErrOMVError, nil
	}
	return "error", nil
}

// writeActionFailure는 성공이 아닌 조작 결과(actionOutcome)의 응답을 쓴다.
func (h *handler) writeActionFailure(w http.ResponseWriter, r *http.Request, s auth.Session, result string, ae *addons.ActionError) {
	switch result {
	case "unauthorized":
		h.expire(w, r, s)
	case api.ErrBadRequest:
		writeError(w, http.StatusBadRequest, api.ErrBadRequest, "invalid action target")
	case api.ErrActionTimeout:
		writeError(w, http.StatusGatewayTimeout, api.ErrActionTimeout, "action timed out")
	case api.ErrActionFailed:
		writeError(w, http.StatusBadGateway, api.ErrActionFailed, "action failed")
	case api.ErrOMVError:
		writeError(w, http.StatusBadGateway, api.ErrOMVError, "rpc call failed")
	case "error":
		writeJSON(w, http.StatusInternalServerError, api.ErrorResponse{Error: "action failed"})
	default:
		writeJSON(w, ae.Status, api.ErrorResponse{Error: ae.Message, Code: ae.Code, Detail: ae.Detail})
	}
}

// isJSONObject는 raw(유효한 JSON)가 객체인지다.
func isJSONObject(raw json.RawMessage) bool {
	trimmed := bytes.TrimLeft(raw, " \t\r\n")
	return len(trimmed) > 0 && trimmed[0] == '{'
}

// inflight는 진행 중인 조작의 (애드온, 대상) 집합이다.
type inflight struct {
	mu   sync.Mutex
	keys map[string]bool
}

func newInflight() *inflight { return &inflight{keys: make(map[string]bool)} }

// start는 key가 진행 중이 아니면 표시하고 true를 반환한다.
func (f *inflight) start(key string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.keys[key] {
		return false
	}
	f.keys[key] = true
	return true
}

func (f *inflight) done(key string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	delete(f.keys, key)
}
