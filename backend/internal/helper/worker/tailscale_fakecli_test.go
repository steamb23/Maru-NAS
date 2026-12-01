package worker

import (
	"encoding/json"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"maru/backend/internal/helper/proto"
	"maru/backend/internal/helper/tailscalecli"
)

// 개발 서버의 가짜 tailscale CLI(cmd/faketailscale)로 worker 연산을 끝까지 시험한다. 가짜 CLI는 실제 CLI의 되돌림
// 검사와 로그인 때 set 전용 설정을 기본값으로 덮는 동작을 흉내 내므로, 플래그를 옮겨 적는 로그인 흐름을 확인할 수 있다.

// fakeCLI는 가짜 CLI를 임시 디렉터리에 빌드하고 시나리오로 상태를 만든 뒤 worker가 쓰게 한다.
func fakeCLI(t *testing.T, e *env, scenario string) string {
	t.Helper()
	if testing.Short() {
		t.Skip("builds cmd/faketailscale")
	}
	goBin, err := exec.LookPath("go")
	if err != nil {
		t.Skip("go not found")
	}
	cli := filepath.Join(t.TempDir(), "tailscale")
	if out, err := exec.Command(goBin, "build", "-o", cli, "maru/backend/cmd/faketailscale").CombinedOutput(); err != nil {
		t.Fatalf("build: %v\n%s", err, out)
	}
	if out, err := exec.Command(cli, "fake-init", scenario).CombinedOutput(); err != nil {
		t.Fatalf("fake-init: %v\n%s", err, out)
	}
	e.cfg.Tailscale = tailscalecli.DevLocator(cli)
	e.job.Scope = proto.ScopeRoot
	return cli
}

func cliJSON(t *testing.T, cli string, v any, args ...string) {
	t.Helper()
	out, err := exec.Command(cli, args...).Output()
	if err != nil {
		t.Fatalf("%v: %v", args, err)
	}
	if err := json.Unmarshal(out, v); err != nil {
		t.Fatalf("%v: %v", args, err)
	}
}

func cliState(t *testing.T, cli string) string {
	t.Helper()
	var st struct{ BackendState string }
	cliJSON(t, cli, &st, "status", "--json")
	return st.BackendState
}

func TestTailscaleFakeCLILogin(t *testing.T) {
	e := newEnv(t)
	cli := fakeCLI(t, e, "needs-login")
	var before map[string]any
	cliJSON(t, cli, &before, "get", "--json")

	var res proto.TailscaleUpResult
	resp, _, err := e.run(proto.ScopeRoot, proto.ActionTailscaleUp, nil, nil)
	if err != nil || resp.Decode(&res) != nil {
		t.Fatalf("up: %+v %v %q", resp, err, Detail(err))
	}
	if res.BackendState != "NeedsLogin" || !strings.HasPrefix(res.AuthURL, "https://login.example.com/a/") {
		t.Fatalf("result %+v", res)
	}
	// 기본값이 아닌 up 설정(호스트 이름, 서브넷 경로)은 플래그로 옮겨 지키고, up이 덮은 set 전용 설정(자동 업데이트,
	// 웹 관리 화면)은 되돌린다.
	var after map[string]any
	cliJSON(t, cli, &after, "get", "--json")
	for k, v := range before {
		if after[k] != v {
			t.Errorf("%s: %v -> %v", k, v, after[k])
		}
	}
	if before["webclient"] != true || before["hostname"] != "maru-nas" {
		t.Fatalf("scenario prefs changed: %v", before)
	}
}

// 출구 노드 없이 LAN 허용만 켜진 설정은 up 플래그로 옮길 수 없어 잠시 끄고 로그인한 뒤 되돌린다.
func TestTailscaleFakeCLILoginLANAccess(t *testing.T) {
	e := newEnv(t)
	cli := fakeCLI(t, e, "needs-login")
	if out, err := exec.Command(cli, "set", "--exit-node-allow-lan-access=true").CombinedOutput(); err != nil {
		t.Fatalf("set: %v %s", err, out)
	}
	var res proto.TailscaleUpResult
	resp, _, err := e.run(proto.ScopeRoot, proto.ActionTailscaleUp, nil, nil)
	if err != nil || resp.Decode(&res) != nil || res.AuthURL == "" {
		t.Fatalf("up: %+v %v %q", resp, err, Detail(err))
	}
	var prefs map[string]any
	cliJSON(t, cli, &prefs, "get", "--json")
	if prefs["exit-node-allow-lan-access"] != true || prefs["webclient"] != true {
		t.Fatalf("prefs not restored: %v", prefs)
	}
}

// get이 알려 주지 않는 up 설정(광고 태그)이 있으면 옮겨 적을 수 없으므로 tailscale_manual이다. 설정은 그대로다.
func TestTailscaleFakeCLILoginTagged(t *testing.T) {
	e := newEnv(t)
	cli := fakeCLI(t, e, "needs-login-tagged")
	var before, after map[string]any
	cliJSON(t, cli, &before, "get", "--json")
	resp, _, err := e.run(proto.ScopeRoot, proto.ActionTailscaleUp, nil, nil)
	if resp.Code != proto.CodeTailscaleManual || strings.Contains(Detail(err), "tag:nas") {
		t.Fatalf("up: %+v %q", resp, Detail(err))
	}
	cliJSON(t, cli, &after, "get", "--json")
	for k, v := range before {
		if after[k] != v {
			t.Errorf("%s: %v -> %v", k, v, after[k])
		}
	}
}

func TestTailscaleFakeCLIFresh(t *testing.T) {
	e := newEnv(t)
	cli := fakeCLI(t, e, "fresh")
	var res proto.TailscaleUpResult
	resp, _, err := e.run(proto.ScopeRoot, proto.ActionTailscaleUp, nil, nil)
	if err != nil || resp.Decode(&res) != nil || res.AuthURL == "" {
		t.Fatalf("up: %+v %+v %v", res, resp, err)
	}
	if s := cliState(t, cli); s != "NeedsLogin" {
		t.Fatalf("state %s", s)
	}
}

func TestTailscaleFakeCLIConnect(t *testing.T) {
	e := newEnv(t)
	cli := fakeCLI(t, e, "stopped")
	var res proto.TailscaleUpResult
	resp, _, err := e.run(proto.ScopeRoot, proto.ActionTailscaleUp, nil, nil)
	if err != nil || resp.Decode(&res) != nil {
		t.Fatalf("up: %+v %v", resp, err)
	}
	if res != (proto.TailscaleUpResult{BackendState: "Running"}) || cliState(t, cli) != "Running" {
		t.Fatalf("result %+v", res)
	}
	if _, _, err := e.run(proto.ScopeRoot, proto.ActionTailscaleDown, nil, nil); err != nil {
		t.Fatalf("down: %v", err)
	}
	if s := cliState(t, cli); s != "Stopped" {
		t.Fatalf("after down %s", s)
	}
	if _, _, err := e.run(proto.ScopeRoot, proto.ActionTailscaleLogout, nil, nil); err != nil {
		t.Fatalf("logout: %v", err)
	}
	if s := cliState(t, cli); s != "NeedsLogin" {
		t.Fatalf("after logout %s", s)
	}
}

func TestTailscaleFakeCLISet(t *testing.T) {
	e := newEnv(t)
	cli := fakeCLI(t, e, "running")
	resp, _, err := e.run(proto.ScopeRoot, proto.ActionTailscaleSet, proto.TailscaleSetParams{
		Hostname:               ptr("nas-2"),
		ExitNode:               ptr("100.101.102.120"),
		ExitNodeAllowLANAccess: ptr(true),
		AdvertiseRoutes:        &[]string{"192.168.10.0/24", "10.20.0.0/16"},
	}, nil)
	if err != nil {
		t.Fatalf("set: %+v %v %q", resp, err, Detail(err))
	}
	var prefs map[string]any
	cliJSON(t, cli, &prefs, "get", "--json")
	if prefs["hostname"] != "nas-2" || prefs["exit-node"] != "100.101.102.120" ||
		prefs["advertise-routes"] != "192.168.10.0/24,10.20.0.0/16" || prefs["exit-node-allow-lan-access"] != true {
		t.Fatalf("prefs %v", prefs)
	}
	// 출구 노드를 쓰는 동안 출구 노드로 제공하면 CLI가 거절한다(도우미 검사는 같은 요청 안의 조합만 본다).
	resp, _, err = e.run(proto.ScopeRoot, proto.ActionTailscaleSet, proto.TailscaleSetParams{AdvertiseExitNode: ptr(true)}, nil)
	if resp.Code != proto.CodeTailscaleFailed || !strings.Contains(Detail(err), "Cannot advertise an exit node") {
		t.Fatalf("conflict: %+v %q", resp, Detail(err))
	}
}

func TestTailscaleFakeCLIDaemonDown(t *testing.T) {
	e := newEnv(t)
	fakeCLI(t, e, "daemon-down")
	resp, _, _ := e.run(proto.ScopeRoot, proto.ActionTailscaleUp, nil, nil)
	if resp.Code != proto.CodeTailscaleUnavailable {
		t.Fatalf("up: %+v", resp)
	}
	resp, _, _ = e.run(proto.ScopeRoot, proto.ActionTailscaleSet, proto.TailscaleSetParams{SSH: ptr(true)}, nil)
	if resp.Code != proto.CodeTailscaleUnavailable {
		t.Fatalf("set: %+v", resp)
	}
}
