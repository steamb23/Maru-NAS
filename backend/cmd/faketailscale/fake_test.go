package main

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

var t0 = time.Date(2026, 12, 1, 9, 0, 0, 0, time.UTC)

func scenario(t *testing.T, name string) *state {
	t.Helper()
	st, err := newState(name, t0)
	if err != nil {
		t.Fatal(err)
	}
	return st
}

func runOK(t *testing.T, st *state, now time.Time, args ...string) string {
	t.Helper()
	r := run(st, args, now)
	if r.code != 0 {
		t.Fatalf("%v: exit %d: %s", args, r.code, r.stderr)
	}
	return string(r.stdout)
}

func backend(t *testing.T, st *state, now time.Time) string {
	t.Helper()
	var s struct{ BackendState, AuthURL string }
	if err := json.Unmarshal([]byte(runOK(t, st, now, "status", "--json")), &s); err != nil {
		t.Fatal(err)
	}
	return s.BackendState
}

func TestScenarios(t *testing.T) {
	for _, name := range scenarioNames {
		st := scenario(t, name)
		r := run(st, []string{"status", "--json"}, t0)
		if name == scenarioDaemonDown {
			if r.code != 1 || !strings.Contains(string(r.stderr), "doesn't appear to be running") {
				t.Errorf("%s: %+v", name, r)
			}
			continue
		}
		var s statusOut
		if r.code != 0 || json.Unmarshal(r.stdout, &s) != nil {
			t.Errorf("%s: %+v", name, r)
		}
	}
	if _, err := newState("nope", t0); err == nil {
		t.Fatal("unknown scenario accepted")
	}
}

func TestUpRevertCheckAndLogin(t *testing.T) {
	st := scenario(t, scenarioNeedsLogin)
	// 기본값이 아닌 up 설정을 적지 않으면 실제 CLI처럼 거절하고 적어야 할 플래그를 알린다.
	r := run(st, []string{"up", "--json"}, t0)
	if r.code != 1 || !strings.Contains(string(r.stderr), "\ttailscale up --advertise-routes=192.168.10.0/24 --hostname=maru-nas") {
		t.Fatalf("revert check: %+v %s", r, r.stderr)
	}
	r = run(st, []string{"up", "--json", "--timeout=8s", "--hostname=maru-nas", "--advertise-routes=192.168.10.0/24"}, t0)
	var js struct{ AuthURL, BackendState string }
	if r.code != 1 || json.Unmarshal(r.stdout[strings.Index(string(r.stdout), "{"):], &js) != nil ||
		!strings.HasPrefix(js.AuthURL, "https://login.example.com/a/") || js.BackendState != stateNeedsLogin {
		t.Fatalf("login: %+v %s", r, r.stdout)
	}
	if !strings.HasPrefix(string(r.stdout), "Warning: IPv6 forwarding is disabled.") {
		t.Fatalf("no warning: %s", r.stdout)
	}
	// 로그인하면 set 전용 설정은 기본값으로 돌아간다.
	if st.flag("webclient") || st.flag("auto-update") {
		t.Fatalf("set-only prefs kept: %v", st.Prefs)
	}
	if b := backend(t, st, t0.Add(loginDelay-time.Second)); b != stateNeedsLogin {
		t.Fatalf("logged in early: %s", b)
	}
	if b := backend(t, st, t0.Add(loginDelay)); b != stateRunning || !st.LoggedIn || st.AuthURL != "" {
		t.Fatalf("not logged in: %s %+v", b, st)
	}
}

func TestUpDownLogout(t *testing.T) {
	st := scenario(t, scenarioRunning)
	runOK(t, st, t0, "down")
	if b := backend(t, st, t0); b != stateStopped {
		t.Fatal(b)
	}
	// 로그인한 기기의 플래그 없는 up은 설정을 보지 않고 연결만 켠다.
	runOK(t, st, t0, "up")
	if b := backend(t, st, t0); b != stateRunning {
		t.Fatal(b)
	}
	runOK(t, st, t0, "logout")
	if b := backend(t, st, t0); b != stateNeedsLogin {
		t.Fatal(b)
	}
	if out := string(run(st, []string{"ping", "100.101.102.110"}, t0).stdout); out != "Logged out.\n" {
		t.Fatalf("ping while logged out: %q", out)
	}
}

func TestSet(t *testing.T) {
	st := scenario(t, scenarioRunning)
	runOK(t, st, t0, "set", "--hostname=NAS_1", "--exit-node=vps-exit", "--exit-node-allow-lan-access")
	if st.str("hostname") != "NAS_1" || st.str("exit-node") != "100.101.102.120" || !st.flag("exit-node-allow-lan-access") {
		t.Fatalf("prefs %v", st.Prefs)
	}
	var s statusOut
	if err := json.Unmarshal([]byte(runOK(t, st, t0, "status", "--json")), &s); err != nil {
		t.Fatal(err)
	}
	if s.ExitNodeStatus == nil || s.Self.DNSName != "nas-1."+magicDNS+"." {
		t.Fatalf("status %+v %+v", s.ExitNodeStatus, s.Self)
	}
	for _, tc := range []struct {
		args []string
		want string
	}{
		{[]string{"set", "--advertise-exit-node"}, "Cannot advertise an exit node"},
		{[]string{"set", "--advertise-routes=192.168.10.5/24"}, "non-address bits"},
		{[]string{"set", "--advertise-routes=0.0.0.0/0"}, "together"},
		{[]string{"set", "--exit-node=100.101.102.110"}, "not advertising an exit node"},
		{[]string{"set", "--nope=1"}, "not defined"},
		{[]string{"set"}, "no flags"},
	} {
		r := run(st, tc.args, t0)
		if r.code == 0 || !strings.Contains(string(r.stderr), tc.want) {
			t.Errorf("%v: %+v %s", tc.args, r, r.stderr)
		}
	}
	if st.flag("advertise-exit-node") || st.str("advertise-routes") != "192.168.10.0/24" {
		t.Fatalf("rejected set changed prefs: %v", st.Prefs)
	}
}

func TestPing(t *testing.T) {
	st := scenario(t, scenarioRunning)
	r := run(st, []string{"ping", "-c", "3", "100.101.102.110"}, t0)
	if r.code != 0 || string(r.stdout) != "pong from laptop (100.101.102.110) via 192.168.10.30:41641 in 4ms\n" {
		t.Fatalf("direct: %+v %s", r, r.stdout)
	}
	r = run(st, []string{"ping", "-c", "2", "100.101.102.111"}, t0)
	if r.code != 1 || strings.Count(string(r.stdout), "via DERP(tok)") != 2 || string(r.stderr) != "direct connection not established\n" {
		t.Fatalf("derp: %+v %s", r, r.stdout)
	}
	r = run(st, []string{"ping", "--until-direct=false", "-c", "2", "100.101.102.111"}, t0)
	if r.code != 0 {
		t.Fatalf("derp without until-direct: %+v", r)
	}
	r = run(st, []string{"ping", "-c", "1", "100.101.102.140"}, t0)
	if r.code != 1 || !strings.Contains(string(r.stdout), "timed out") || string(r.stderr) != "no reply\n" {
		t.Fatalf("offline: %+v %s", r, r.stdout)
	}
}
