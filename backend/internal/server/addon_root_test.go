package server

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"maru/backend/internal/addons"
	"maru/backend/internal/api"
	"maru/backend/internal/auth"
	"maru/backend/internal/helper/proto"
)

// rootEnv는 root 연산을 쓰는 시험 애드온(rooted)과 쓰지 않는 애드온(plain)을 등록하고, 가짜 도우미가 인자를 기록하는
// 가짜 tailscale CLI를 부르게 한 환경이다.
//
// rooted의 조작: down(선언한 tailscale.down), sneaky(선언하지 않은 tailscale.logout), set(잘못된 인자의 tailscale.set,
// 도우미가 거절), via(접속 경로를 돌려주는 Query). plain의 check는 Root가 nil인지 돌려준다.
type rootEnv struct {
	*env
	calls string
}

func newRootEnv(t *testing.T, opts envOptions) *rootEnv {
	t.Helper()
	dir := t.TempDir()
	calls := filepath.Join(dir, "calls")
	cli := filepath.Join(dir, "tailscale")
	script := "#!/bin/sh\necho \"$*\" >> " + calls + "\nexit 0\n"
	if err := os.WriteFile(cli, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	rooted := testAddon("rooted", api.Requirements{Admin: true}, api.RPCMethods{})
	rooted.Manifest.Root = []string{proto.ActionTailscaleDown, proto.ActionTailscaleSet}
	rooted.Manifest.Actions = []api.ActionDecl{{Name: "down", Admin: true}, {Name: "sneaky", Admin: true},
		{Name: "set", Admin: true}, {Name: "via", Admin: true}}
	rooted.Actions = map[string]addons.Action{
		"down": {Run: func(ctx context.Context, req addons.ActionRequest) error {
			return req.Root.Run(ctx, proto.ActionTailscaleDown, nil, nil)
		}},
		"sneaky": {Run: func(ctx context.Context, req addons.ActionRequest) error {
			return req.Root.Run(ctx, proto.ActionTailscaleLogout, nil, nil)
		}},
		"set": {Run: func(ctx context.Context, req addons.ActionRequest) error {
			return req.Root.Run(ctx, proto.ActionTailscaleSet, proto.TailscaleSetParams{}, nil)
		}},
		"via": {Query: func(_ context.Context, req addons.ActionRequest) (any, error) {
			return map[string]bool{"via": req.ViaTailnet}, nil
		}},
	}
	plain := testAddon("plain", api.Requirements{}, api.RPCMethods{Write: []string{"UserMgmt.setUserByContext"}})
	plain.Manifest.Actions = []api.ActionDecl{{Name: "check"}}
	plain.Actions = map[string]addons.Action{
		"check": {Query: func(_ context.Context, req addons.ActionRequest) (any, error) {
			return map[string]bool{"root": req.Root != nil}, nil
		}},
	}
	opts.addons = testRegistry(t, rooted, plain)
	if opts.helper {
		opts.tailscaleCLI = cli
	}
	return &rootEnv{env: newEnv(t, opts), calls: calls}
}

func (e *rootEnv) cliCalls() string {
	b, _ := os.ReadFile(e.calls)
	return strings.TrimSpace(string(b))
}

func TestAddonRootAction(t *testing.T) {
	e := newRootEnv(t, envOptions{helper: true})
	b := e.browser()
	loginTOTP(t, b)
	run := func(action string) *httptest.ResponseRecorder {
		return b.do(http.MethodPost, "/api/addons/rooted/actions/"+action, api.ActionRequest{})
	}
	// 상승하지 않았으면 도우미가 거절하고 CLI는 불리지 않는다.
	wantCode(t, run("down"), http.StatusForbidden, api.ErrElevationRequired)
	if c := e.cliCalls(); c != "" {
		t.Fatalf("cli called without elevation: %q", c)
	}
	wantStatus(t, b.do(http.MethodPost, "/api/helper/elevation", api.ElevationRequest{Password: "totp"}), http.StatusOK)
	wantStatus(t, run("down"), http.StatusNoContent)
	if c := e.cliCalls(); c != "down" {
		t.Fatalf("cli calls %q", c)
	}
	// manifest에 밝히지 않은 root 연산은 도우미에 보내지 않는다.
	wantStatus(t, run("sneaky"), http.StatusInternalServerError)
	// 도우미가 인자를 거절하면 400이다.
	wantCode(t, run("set"), http.StatusBadRequest, api.ErrBadRequest)
	if c := e.cliCalls(); c != "down" {
		t.Fatalf("cli calls %q", c)
	}
	if logs := e.logs.String(); !strings.Contains(logs, "root action not declared: tailscale.logout") {
		t.Fatalf("undeclared root action not logged:\n%s", logs)
	}

	// root를 밝히지 않은 애드온에는 root 호출기가 없다.
	got := decode[map[string]bool](t, b.do(http.MethodPost, "/api/addons/plain/actions/check", api.ActionRequest{}))
	if got["root"] {
		t.Fatal("root caller given to an addon without root actions")
	}
}

func TestAddonRootActionNotAllowed(t *testing.T) {
	e := newRootEnv(t, envOptions{helper: true})
	b := e.browser()
	// 가짜 admin은 OMV 관리자지만 상승할 수 없다. 상승 없이 부르면 elevation_required다.
	wantStatus(t, b.login("admin", "admin"), http.StatusOK)
	wantCode(t, b.do(http.MethodPost, "/api/addons/rooted/actions/down", api.ActionRequest{}), http.StatusForbidden, api.ErrElevationRequired)
	wantCode(t, b.do(http.MethodPost, "/api/helper/elevation", api.ElevationRequest{Password: "admin"}), http.StatusForbidden, api.ErrElevationNotAllowed)
	if c := e.cliCalls(); c != "" {
		t.Fatalf("cli calls %q", c)
	}
}

func TestAddonRootActionNoHelper(t *testing.T) {
	e := newRootEnv(t, envOptions{})
	b := e.browser()
	wantStatus(t, b.login("admin", "admin"), http.StatusOK)
	wantCode(t, b.do(http.MethodPost, "/api/addons/rooted/actions/down", api.ActionRequest{}), http.StatusServiceUnavailable, api.ErrHelperUnavailable)
}

func TestActionViaTailnet(t *testing.T) {
	e := newRootEnv(t, envOptions{})
	b := e.browser()
	wantStatus(t, b.login("admin", "admin"), http.StatusOK)
	via := func(xff string) bool {
		t.Helper()
		if xff != "" {
			b.header.Set("X-Forwarded-For", xff)
		} else {
			b.header.Del("X-Forwarded-For")
		}
		return decode[map[string]bool](t, b.do(http.MethodPost, "/api/addons/rooted/actions/via", api.ActionRequest{}))["via"]
	}
	for xff, want := range map[string]bool{
		"":                     false,
		"192.168.10.20":        false,
		"100.101.102.103":      true,
		"fd7a:115c:a1e0::6501": true,
		"100.128.0.1":          false,
		// 프록시가 덧붙인 마지막 값만 믿는다.
		"100.101.102.103, 192.168.10.20": false,
	} {
		if got := via(xff); got != want {
			t.Errorf("X-Forwarded-For %q: via = %t", xff, got)
		}
	}
}

func TestHelperActionErrorCodes(t *testing.T) {
	h := &handler{}
	for code, want := range map[string]struct {
		status int
		code   string
	}{
		proto.CodeElevationRequired:    {http.StatusForbidden, api.ErrElevationRequired},
		proto.CodeElevationNotAllowed:  {http.StatusForbidden, api.ErrElevationNotAllowed},
		proto.CodeBadRequest:           {http.StatusBadRequest, api.ErrBadRequest},
		proto.CodeBusy:                 {http.StatusTooManyRequests, api.ErrHelperBusy},
		proto.CodeTimeout:              {http.StatusGatewayTimeout, api.ErrActionTimeout},
		proto.CodeTailscaleUnavailable: {http.StatusServiceUnavailable, api.ErrTailscaleUnavailable},
		proto.CodeTailscaleFailed:      {http.StatusBadGateway, api.ErrTailscaleFailed},
		proto.CodeTailscaleManual:      {http.StatusConflict, api.ErrTailscaleManual},
		"something_new":                {http.StatusServiceUnavailable, api.ErrHelperUnavailable},
	} {
		var ae *addons.ActionError
		if err := h.helperActionError(auth.Session{}, proto.NewError(code)); !errors.As(err, &ae) || ae.Status != want.status || ae.Code != want.code {
			t.Errorf("%s: %+v", code, err)
		}
	}
}
