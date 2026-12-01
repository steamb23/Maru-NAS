package worker

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"maru/backend/internal/helper/proto"
	"maru/backend/internal/helper/tailscalecli"
)

// fakeTailscale은 인자를 calls에 한 줄씩(인자는 '|'로 나눔) 남기고, 디렉터리의 파일로 답하는 가짜 tailscale CLI다.
//   - status.json, get.json: status·get의 출력. get.next가 있으면 처음 get 뒤에 get.json을 그것으로 바꾼다
//   - up.out, up.rc: up의 stdout과 종료 코드
//   - fail.err, fail.rc: 있으면 status·get을 뺀 모든 명령이 이 stderr와 종료 코드로 실패한다
type fakeTailscale struct {
	t   *testing.T
	dir string
}

const fakeTailscaleScript = `#!/bin/sh
d=$(dirname "$0")
line=""
for a in "$@"; do line="$line$a|"; done
echo "$line" >> "$d/calls"
case "$1" in
status) cat "$d/status.json"; exit 0 ;;
get)
	cat "$d/get.json"
	if [ -f "$d/get.next" ]; then mv "$d/get.next" "$d/get.json"; fi
	exit 0 ;;
esac
if [ -f "$d/fail.err" ]; then cat "$d/fail.err" >&2; exit "$(cat "$d/fail.rc")"; fi
if [ "$1" = up ]; then
	[ -f "$d/up.out" ] && cat "$d/up.out"
	exit "$(cat "$d/up.rc" 2>/dev/null || echo 0)"
fi
exit 0
`

func newFakeTailscale(t *testing.T, e *env) *fakeTailscale {
	t.Helper()
	dir := t.TempDir()
	f := &fakeTailscale{t: t, dir: dir}
	f.write("tailscale", fakeTailscaleScript)
	if err := os.Chmod(filepath.Join(dir, "tailscale"), 0o755); err != nil {
		t.Fatal(err)
	}
	f.write("status.json", `{"BackendState":"Running"}`)
	f.write("get.json", `{}`)
	e.cfg.Tailscale = tailscalecli.DevLocator(filepath.Join(dir, "tailscale"))
	e.job.Scope = proto.ScopeRoot
	return f
}

func (f *fakeTailscale) write(name, body string) {
	f.t.Helper()
	if err := os.WriteFile(filepath.Join(f.dir, name), []byte(body), 0o644); err != nil {
		f.t.Fatal(err)
	}
}

// calls는 받은 호출이다(호출마다 인자를 '|'로 이은 문자열).
func (f *fakeTailscale) calls() []string {
	f.t.Helper()
	b, err := os.ReadFile(filepath.Join(f.dir, "calls"))
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		f.t.Fatal(err)
	}
	var out []string
	for _, l := range strings.Split(strings.TrimSpace(string(b)), "\n") {
		out = append(out, strings.TrimSuffix(l, "|"))
	}
	return out
}

func (f *fakeTailscale) reset() { os.Remove(filepath.Join(f.dir, "calls")) }

func ptr[T any](v T) *T { return &v }

func TestTailscaleSet(t *testing.T) {
	e := newEnv(t)
	f := newFakeTailscale(t, e)
	routes := []string{"192.168.10.0/24", "fd00:1::/64"}
	p := proto.TailscaleSetParams{
		Hostname:          ptr("nas-1"),
		AcceptRoutes:      ptr(false),
		AdvertiseRoutes:   &routes,
		ExitNode:          ptr(""),
		SSH:               ptr(true),
		StatefulFiltering: ptr(true),
	}
	resp, _, err := e.run(proto.ScopeRoot, proto.ActionTailscaleSet, p, nil)
	if !resp.OK || err != nil {
		t.Fatalf("set: %+v %v", resp, err)
	}
	want := []string{"set|--hostname=nas-1|--accept-routes=false|--advertise-routes=192.168.10.0/24,fd00:1::/64|--exit-node=|--ssh=true|--stateful-filtering=true"}
	if got := f.calls(); !slices.Equal(got, want) {
		t.Fatalf("calls %q", got)
	}

	// 잘못된 인자는 CLI를 부르지 않고 거절한다.
	f.reset()
	empty := []string{}
	for _, bad := range []any{
		proto.TailscaleSetParams{},
		proto.TailscaleSetParams{Hostname: ptr("Bad_Name")},
		proto.TailscaleSetParams{Hostname: ptr("--operator=x")},
		proto.TailscaleSetParams{AdvertiseRoutes: &[]string{"0.0.0.0/0"}},
		proto.TailscaleSetParams{AdvertiseRoutes: &[]string{"100.64.0.0/10"}},
		proto.TailscaleSetParams{AdvertiseRoutes: &[]string{"192.168.10.5/24"}},
		proto.TailscaleSetParams{AdvertiseRoutes: &[]string{"192.168.10.0/24,10.0.0.0/8"}},
		proto.TailscaleSetParams{ExitNode: ptr("192.168.10.1")},
		proto.TailscaleSetParams{ExitNode: ptr("100.90.4.5"), AdvertiseExitNode: ptr(true)},
		map[string]any{"ssh": true, "operator": "maru"},
	} {
		if resp, _, _ := e.run(proto.ScopeRoot, proto.ActionTailscaleSet, bad, nil); resp.OK || resp.Code != proto.CodeBadRequest {
			t.Errorf("%+v: %+v", bad, resp)
		}
	}
	if got := f.calls(); got != nil {
		t.Fatalf("bad requests reached the cli: %q", got)
	}
	// 빈 경로 목록은 광고를 끈다.
	if resp, _, _ := e.run(proto.ScopeRoot, proto.ActionTailscaleSet, proto.TailscaleSetParams{AdvertiseRoutes: &empty}, nil); !resp.OK {
		t.Fatalf("clear routes: %+v", resp)
	}
	if got := f.calls(); !slices.Equal(got, []string{"set|--advertise-routes="}) {
		t.Fatalf("calls %q", got)
	}

	// CLI가 거절하면 tailscale_failed이고, 그 문구는 도우미 로그용 설명에만 담긴다.
	f.write("fail.err", "Cannot advertise an exit node and use an exit node at the same time.\n")
	f.write("fail.rc", "1")
	resp, _, err = e.run(proto.ScopeRoot, proto.ActionTailscaleSet, proto.TailscaleSetParams{AdvertiseExitNode: ptr(true)}, nil)
	if resp.OK || resp.Code != proto.CodeTailscaleFailed || len(resp.Result) != 0 {
		t.Fatalf("cli failure: %+v", resp)
	}
	if d := Detail(err); !strings.Contains(d, "Cannot advertise an exit node") {
		t.Fatalf("detail %q", d)
	}
	// tailscaled에 닿지 못하면 tailscale_unavailable이다.
	f.write("fail.err", "failed to connect to local tailscaled; it doesn't appear to be running\n")
	if resp, _, _ := e.run(proto.ScopeRoot, proto.ActionTailscaleSet, proto.TailscaleSetParams{SSH: ptr(false)}, nil); resp.Code != proto.CodeTailscaleUnavailable {
		t.Fatalf("daemon down: %+v", resp)
	}
}

func TestTailscaleUnavailable(t *testing.T) {
	e := newEnv(t)
	e.job.Scope = proto.ScopeRoot
	// 개발용 경로가 없으면 실제 CLI를 찾지 않고 설치되지 않음이다.
	e.cfg.Tailscale = tailscalecli.DevLocator(filepath.Join(t.TempDir(), "tailscale"))
	for _, action := range []string{proto.ActionTailscaleUp, proto.ActionTailscaleDown, proto.ActionTailscaleLogout} {
		if resp, _, _ := e.run(proto.ScopeRoot, action, nil, nil); resp.Code != proto.CodeTailscaleUnavailable {
			t.Errorf("%s: %+v", action, resp)
		}
	}
	if resp, _, _ := e.run(proto.ScopeRoot, proto.ActionTailscaleSet, proto.TailscaleSetParams{SSH: ptr(true)}, nil); resp.Code != proto.CodeTailscaleUnavailable {
		t.Errorf("set: %+v", resp)
	}
}

func TestTailscaleDownLogout(t *testing.T) {
	e := newEnv(t)
	f := newFakeTailscale(t, e)
	for _, action := range []string{proto.ActionTailscaleDown, proto.ActionTailscaleLogout} {
		if resp, _, err := e.run(proto.ScopeRoot, action, nil, nil); !resp.OK || err != nil {
			t.Fatalf("%s: %+v %v", action, resp, err)
		}
	}
	if got := f.calls(); !slices.Equal(got, []string{"down", "logout"}) {
		t.Fatalf("calls %q", got)
	}
	// down은 인자를 읽지 않는다. 보내도 CLI 인자로 가지 않는다.
	f.reset()
	if resp, _, _ := e.run(proto.ScopeRoot, proto.ActionTailscaleDown, map[string]any{"accept-risk": "all"}, nil); !resp.OK {
		t.Fatalf("down with params: %+v", resp)
	}
	if got := f.calls(); !slices.Equal(got, []string{"down"}) {
		t.Fatalf("calls %q", got)
	}
}

func TestTailscaleUpLoggedIn(t *testing.T) {
	e := newEnv(t)
	f := newFakeTailscale(t, e)
	f.write("status.json", `{"BackendState":"Stopped","Self":{"HostName":"nas"}}`)
	var res proto.TailscaleUpResult
	resp, _, err := e.run(proto.ScopeRoot, proto.ActionTailscaleUp, nil, nil)
	if err != nil || resp.Decode(&res) != nil {
		t.Fatalf("up: %+v %v", resp, err)
	}
	if res != (proto.TailscaleUpResult{BackendState: "Running"}) {
		t.Fatalf("result %+v", res)
	}
	// 로그인한 기기는 플래그 없는 up으로 연결만 켠다(설정을 다시 적지 않는다).
	if got := f.calls(); !slices.Equal(got, []string{"status|--json", "up"}) {
		t.Fatalf("calls %q", got)
	}
}

func TestTailscaleUpLogin(t *testing.T) {
	e := newEnv(t)
	f := newFakeTailscale(t, e)
	f.write("status.json", `{"BackendState":"NeedsLogin"}`)
	f.write("get.json", `{"accept-dns":true,"accept-routes":true,"advertise-connector":false,"advertise-exit-node":false,
		"advertise-routes":"192.168.10.0/24","auto-update":true,"exit-node":"100.90.4.5","exit-node-allow-lan-access":true,
		"hostname":"nas-1","netfilter-mode":"on","nickname":"","operator":"","relay-server-port":"",
		"relay-server-static-endpoints":"","report-posture":false,"shields-up":false,"snat-subnet-routes":true,"ssh":true,
		"stateful-filtering":false,"update-check":false,"webclient":true}`)
	// up은 up 플래그에 없는 설정을 기본값으로 덮는다.
	f.write("get.next", `{"accept-dns":true,"accept-routes":true,"advertise-connector":false,"advertise-exit-node":false,
		"advertise-routes":"192.168.10.0/24","auto-update":false,"exit-node":"100.90.4.5","exit-node-allow-lan-access":true,
		"hostname":"nas-1","netfilter-mode":"on","nickname":"","operator":"","relay-server-port":"",
		"relay-server-static-endpoints":"","report-posture":false,"shields-up":false,"snat-subnet-routes":true,"ssh":true,
		"stateful-filtering":false,"update-check":true,"webclient":false}`)
	// 실제 CLI처럼 경고 줄 뒤에 탭으로 들여쓴 JSON을 내고 시간 초과로 1을 낸다.
	f.write("up.out", "Warning: IPv6 forwarding is disabled.\nSubnet routes and exit nodes may not work correctly.\n{\n\t\"AuthURL\": \"https://login.example.test/a/0f3c\",\n\t\"QR\": \"data:image/png;base64,AAAA\",\n\t\"BackendState\": \"NeedsLogin\"\n}\n")
	f.write("up.rc", "1")
	var res proto.TailscaleUpResult
	resp, _, err := e.run(proto.ScopeRoot, proto.ActionTailscaleUp, nil, nil)
	if err != nil || resp.Decode(&res) != nil {
		t.Fatalf("up: %+v %v", resp, err)
	}
	if res != (proto.TailscaleUpResult{BackendState: "NeedsLogin", AuthURL: "https://login.example.test/a/0f3c"}) {
		t.Fatalf("result %+v", res)
	}
	want := []string{
		"status|--json",
		"get|--json",
		"up|--json|--timeout=8s|--accept-dns=true|--accept-routes=true|--advertise-connector=false|--advertise-exit-node=false|" +
			"--advertise-routes=192.168.10.0/24|--exit-node=100.90.4.5|--hostname=nas-1|--netfilter-mode=on|--operator=|" +
			"--report-posture=false|--shields-up=false|--snat-subnet-routes=true|--ssh=true|--stateful-filtering=false|" +
			"--exit-node-allow-lan-access=true",
		"get|--json",
		"set|--auto-update=true|--update-check=false|--webclient=true",
	}
	if got := f.calls(); !slices.Equal(got, want) {
		t.Fatalf("calls\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}

	// 로그인 주소 없이 실패하면 tailscale_failed이고 stdout·stderr를 설명에 담지 않는다.
	f.reset()
	f.write("up.out", "")
	f.write("fail.err", "To authenticate, visit:\n\n\thttps://login.example.test/a/secret\n")
	f.write("fail.rc", "1")
	resp, _, err = e.run(proto.ScopeRoot, proto.ActionTailscaleUp, nil, nil)
	if resp.Code != proto.CodeTailscaleFailed || strings.Contains(Detail(err), "login.example.test") {
		t.Fatalf("up failure: %+v %q", resp, Detail(err))
	}
}

func TestLastUpJSON(t *testing.T) {
	for _, tc := range []struct {
		in   string
		want upJSON
	}{
		{"", upJSON{}},
		{"Warning: x {not json}\n", upJSON{}},
		{"{\n\t\"AuthURL\": \"u1\",\n\t\"BackendState\": \"NeedsLogin\"\n}\n", upJSON{AuthURL: "u1", BackendState: "NeedsLogin"}},
		// 로그인되면 주소 없는 두 번째 객체가 온다. 주소는 앞 객체의 것을 남긴다.
		{"{\"AuthURL\":\"u1\",\"BackendState\":\"NeedsLogin\"}\n{\"BackendState\":\"Running\"}\n", upJSON{AuthURL: "u1", BackendState: "Running"}},
		// 잘린 객체는 버린다.
		{"{\"AuthURL\":\"u1\"}\n{\"BackendState\":", upJSON{AuthURL: "u1"}},
	} {
		if got := lastUpJSON([]byte(tc.in)); got != tc.want {
			t.Errorf("%q: %+v", tc.in, got)
		}
	}
}

// 사용자 범위로는 부를 수 없다(부모가 막지만 worker도 다시 본다).
func TestTailscaleUserScopeRejected(t *testing.T) {
	e := newEnv(t)
	f := newFakeTailscale(t, e)
	e.job.Scope = proto.ScopeUser
	for _, action := range []string{proto.ActionTailscaleUp, proto.ActionTailscaleDown, proto.ActionTailscaleLogout, proto.ActionTailscaleSet} {
		if resp, _, _ := e.run(proto.ScopeUser, action, nil, nil); resp.OK || resp.Code != proto.CodeBadRequest {
			t.Errorf("%s: %+v", action, resp)
		}
	}
	if got := f.calls(); got != nil {
		t.Fatalf("calls %q", got)
	}
}
