package tailscale

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"testing/fstest"

	"maru/backend/internal/addons"
	"maru/backend/internal/api"
	"maru/backend/internal/helper/proto"
	"maru/backend/internal/helper/tailscalecli"
)

// testdata의 JSON은 개발 서버의 가짜 CLI(cmd/faketailscale) 출력이다(합성 값).

func fixture(t *testing.T, name string) []byte {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("testdata", name))
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestParseStatusRunning(t *testing.T) {
	d, err := parseStatus(fixture(t, "status-running.json"))
	if err != nil {
		t.Fatal(err)
	}
	if d.Daemon != "running" || d.BackendState != "Running" || d.Version != "1.104.7" || d.LatestVersion != "1.106.2" {
		t.Fatalf("state %+v", d)
	}
	if d.Self == nil || d.Self.Name != "maru-nas" || d.Self.DNSName != "maru-nas.tailnet-demo.ts.net" ||
		!slices.Equal(d.Self.Addresses, []string{"100.101.102.103", "fd7a:115c:a1e0::6501"}) ||
		!slices.Equal(d.Self.Routes, []string{"192.168.10.0/24"}) || d.Self.Owner != "demo@example.com" {
		t.Fatalf("self %+v", d.Self)
	}
	if d.ExitNodeApproved {
		t.Fatal("exit node approved")
	}
	if d.Tailnet == nil || !d.Tailnet.AdminConsole || d.Tailnet.MagicDNSSuffix != "tailnet-demo.ts.net" {
		t.Fatalf("tailnet %+v", d.Tailnet)
	}
	var names []string
	byName := map[string]api.TailscaleDevice{}
	for _, p := range d.Peers {
		names = append(names, p.Name)
		byName[p.Name] = p
	}
	if !slices.Equal(names, []string{"backup-box", "laptop", "office-pc", "phone", "pi-router", "vps-exit"}) {
		t.Fatalf("peers %v", names)
	}
	for name, want := range map[string]string{"laptop": "direct", "phone": "relay", "office-pc": ""} {
		if got := byName[name].Connection; got != want {
			t.Errorf("%s connection %q", name, got)
		}
	}
	if p := byName["office-pc"]; p.Online || p.LastSeen == "" {
		t.Errorf("office-pc %+v", p)
	}
	if p := byName["backup-box"]; p.Owner != "" || !slices.Equal(p.Tags, []string{"tag:backup"}) || p.KeyExpiry != "" {
		t.Errorf("backup-box %+v", p)
	}
	if p := byName["vps-exit"]; !p.ExitNodeOption || p.ExitNode {
		t.Errorf("vps-exit %+v", p)
	}
	if p := byName["pi-router"]; !slices.Equal(p.Routes, []string{"192.168.50.0/24"}) {
		t.Errorf("pi-router %+v", p)
	}
}

func TestParseStatusExitNode(t *testing.T) {
	d, err := parseStatus(fixture(t, "status-exit-node.json"))
	if err != nil {
		t.Fatal(err)
	}
	var exit []string
	for _, p := range d.Peers {
		if p.ExitNode {
			exit = append(exit, p.Name)
		}
	}
	if !slices.Equal(exit, []string{"vps-exit"}) || len(d.Health) != 1 {
		t.Fatalf("exit %v health %v", exit, d.Health)
	}
}

// 로그인 주소는 status에 있어도 현황에 담지 않는다.
func TestParseStatusNeedsLogin(t *testing.T) {
	raw := fixture(t, "status-needs-login.json")
	if !strings.Contains(string(raw), "https://login.example.com/") {
		t.Fatal("fixture has no login URL to strip")
	}
	d, err := parseStatus(raw)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(d)
	if strings.Contains(string(b), "login.example.com") {
		t.Fatalf("login URL leaked: %s", b)
	}
	if d.BackendState != "NeedsLogin" || d.Tailnet != nil || len(d.Peers) != 0 || d.Self == nil || d.Self.Name != "maru-nas" {
		t.Fatalf("data %+v", d)
	}
}

func TestParseDetail(t *testing.T) {
	p, err := parsePrefs(fixture(t, "get-running.json"))
	if err != nil || !p.AcceptDNS || !slices.Equal(p.AdvertiseRoutes, []string{"192.168.10.0/24"}) || !p.AutoUpdate || p.NetfilterMode != "on" {
		t.Fatalf("prefs %+v %v", p, err)
	}
	dns, err := parseDNS(fixture(t, "dns-running.json"))
	if err != nil || !dns.MagicDNS || !slices.Equal(dns.SearchDomains, []string{"tailnet-demo.ts.net"}) ||
		len(dns.SplitDNS) != 1 || dns.SplitDNS[0].Domain != "corp.example" || !slices.Equal(dns.SystemNameservers, []string{"192.168.10.1"}) {
		t.Fatalf("dns %+v %v", dns, err)
	}
	if dns, err := parseDNS(fixture(t, "dns-needs-login.json")); err != nil || dns.MagicDNS || dns.Resolvers == nil {
		t.Fatalf("dns logged out %+v %v", dns, err)
	}
	s, err := parseServe(fixture(t, "serve-funnel.json"))
	if err != nil || len(s.Entries) != 1 || s.Entries[0] != (api.TailscaleServeEntry{Port: 443, Protocol: "https", Funnel: true}) {
		t.Fatalf("serve %+v %v", s, err)
	}
	if s, err := parseServe(fixture(t, "serve-empty.json")); err != nil || len(s.Entries) != 0 || s.Entries == nil {
		t.Fatalf("serve empty %+v %v", s, err)
	}
	// 포그라운드 serve와 TCP 전달도 읽는다.
	s, err = parseServe([]byte(`{"TCP":{"22":{"TCPForward":"127.0.0.1:22"}},"Foreground":{"x":{"TCP":{"8443":{"HTTPS":true}},
		"AllowFunnel":{"nas.example.ts.net:8443":true}}}}`))
	if err != nil || !slices.Equal(s.Entries, []api.TailscaleServeEntry{{Port: 22, Protocol: "tcp"}, {Port: 8443, Protocol: "https", Funnel: true}}) {
		t.Fatalf("serve foreground %+v %v", s, err)
	}
	if l, err := parseLock(fixture(t, "lock.json")); err != nil || l.Enabled {
		t.Fatalf("lock %+v %v", l, err)
	}
}

func TestParsePing(t *testing.T) {
	out := "pong from laptop (100.101.102.110) via 192.168.10.30:41641 in 4ms\n" +
		"pong from phone (100.101.102.110, 36017) via DERP(tok) in 38.5ms\n" +
		"pong from relay (100.101.102.110) via peer-relay(198.51.100.7:7777:vni:3) in 1.2s\n" +
		"ping \"100.101.102.110\" timed out\n" +
		"pong from other (100.101.102.111) via DERP(tok) in 1ms\n" +
		"Logged out.\nLog in at: https://login.example.com/a/1234\n"
	r := parsePing([]byte(out), "100.101.102.110")
	want := []api.TailscalePingReply{
		{Path: "direct", Via: "192.168.10.30:41641", LatencyMs: 4},
		{Path: "derp", Via: "tok", LatencyMs: 38.5},
		{Path: "peer-relay", Via: "198.51.100.7:7777:vni:3", LatencyMs: 1200},
	}
	if !slices.Equal(r.Replies, want) || r.TimedOut != 1 {
		t.Fatalf("ping %+v", r)
	}
	b, _ := json.Marshal(r)
	if strings.Contains(string(b), "login.example.com") {
		t.Fatal("ping result leaked the login URL")
	}
}

func TestReadHost(t *testing.T) {
	proc := fstest.MapFS{
		"sys/net/ipv4/ip_forward":          {Data: []byte("1\n")},
		"sys/net/ipv6/conf/all/forwarding": {Data: []byte("0\n")},
		"net/route": {Data: []byte("Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT\n" +
			"enp3s0\t00000000\t010AA8C0\t0003\t0\t0\t100\t00000000\t0\t0\t0\n" +
			"enp3s0\t000AA8C0\t00000000\t0001\t0\t0\t100\t00FFFFFF\t0\t0\t0\n" +
			"br0\t0000140A\t00000000\t0001\t0\t0\t0\t0000FFFF\t0\t0\t0\n" +
			"docker0\t000011AC\t00000000\t0001\t0\t0\t0\t0000FFFF\t0\t0\t0\n" +
			"br-1a2b3c4d5e6f\t000013AC\t00000000\t0001\t0\t0\t0\t0000FFFF\t0\t0\t0\n" +
			"lxcbr0\t0003000A\t00000000\t0001\t0\t0\t0\t00FFFFFF\t0\t0\t0\n" +
			"enp3s0\t010AA8C0\t00000000\t0005\t0\t0\t100\tFFFFFFFF\t0\t0\t0\n" +
			"enp3s0\t000AA8C0\t00000000\t0000\t0\t0\t100\t00FFFFFF\t0\t0\t0\n")},
		"net/if_inet6": {Data: []byte("00000000000000000000000000000001 01 80 10 80       lo\n" +
			"20010db8001000000000000000000005 02 40 00 80   enp3s0\n" +
			"fe80000000000000021122fffe334455 02 40 20 80   enp3s0\n" +
			"fd4200000000ab120000000000000001 06 40 00 80   lxcbr0\n" +
			"fd7a115ce1a000000000000000006501 05 80 00 80 tailscale0\n")},
	}
	h := readHost(proc)
	if h.IPv4Forwarding == nil || !*h.IPv4Forwarding || h.IPv6Forwarding == nil || *h.IPv6Forwarding {
		t.Fatalf("forwarding %v %v", h.IPv4Forwarding, h.IPv6Forwarding)
	}
	want := []api.TailscaleLAN{{Interface: "enp3s0", Subnet: "192.168.10.0/24"}, {Interface: "br0", Subnet: "10.20.0.0/16"}, {Interface: "enp3s0", Subnet: "2001:db8:10::/64"}}
	if !slices.Equal(h.LAN, want) {
		t.Fatalf("lan %+v", h.LAN)
	}
	if h := readHost(fstest.MapFS{}); h.IPv4Forwarding != nil || h.LAN == nil || len(h.LAN) != 0 {
		t.Fatalf("empty %+v", h)
	}
}

// fakeRunner는 명령마다 정한 출력으로 답하고 받은 명령을 남긴다.
type fakeRunner struct {
	mu    sync.Mutex
	out   map[string]tailscalecli.Output
	calls []string
}

func (f *fakeRunner) Run(_ context.Context, args ...string) (tailscalecli.Output, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	key := strings.Join(args, " ")
	f.calls = append(f.calls, key)
	if o, ok := f.out[key]; ok {
		return o, nil
	}
	return tailscalecli.Output{}, tailscalecli.ErrNotFound
}

func runningRunner(t *testing.T) *fakeRunner {
	return &fakeRunner{out: map[string]tailscalecli.Output{
		"status --json":       {Stdout: fixture(t, "status-running.json")},
		"get --json":          {Stdout: fixture(t, "get-running.json")},
		"dns status --json":   {Stdout: fixture(t, "dns-running.json")},
		"serve status --json": {Stdout: fixture(t, "serve-empty.json")},
		"lock status --json":  {Stdout: fixture(t, "lock.json")},
		"ping -c 3 --timeout=2s --until-direct=false 100.101.102.111": {
			Stdout: []byte("pong from phone (100.101.102.111) via DERP(tok) in 38ms\n"), Code: 0},
	}}
}

func fetch(t *testing.T, a addons.Addon, q url.Values, via bool) api.TailscaleData {
	t.Helper()
	res, err := a.Fetch(context.Background(), addons.Request{Admin: true, Query: q, ViaTailnet: via, Refresh: true})
	if err != nil {
		t.Fatal(err)
	}
	return res.(api.TailscaleData)
}

func TestFetch(t *testing.T) {
	r := runningRunner(t)
	a := New(Deps{CLI: r, Proc: fstest.MapFS{}})
	// 위젯(기본)은 status만 읽는다.
	d := fetch(t, a, url.Values{}, false)
	if d.Prefs != nil || d.DNS != nil || !slices.Equal(r.calls, []string{"status --json"}) || d.ViaTailnet {
		t.Fatalf("basic %+v calls %v", d, r.calls)
	}
	d = fetch(t, a, url.Values{"detail": {"1"}}, true)
	if d.Prefs == nil || d.DNS == nil || d.Serve == nil || d.Lock == nil || d.Host == nil || len(d.FailedSources) != 0 || !d.ViaTailnet {
		t.Fatalf("detail %+v", d)
	}
	// 접속 경로는 요청마다 정하고 캐시에 남기지 않는다.
	res, _ := a.Fetch(context.Background(), addons.Request{Admin: true, Query: url.Values{"detail": {"1"}}})
	if res.(api.TailscaleData).ViaTailnet {
		t.Fatal("ViaTailnet cached")
	}
	// 보조 명령이 실패하면 그 항목만 비우고 출처 실패로 알린다.
	delete(r.out, "dns status --json")
	d = fetch(t, a, url.Values{"detail": {"1"}}, false)
	if d.DNS != nil || d.Prefs == nil || !slices.Equal(d.FailedSources, []string{Source}) {
		t.Fatalf("partial %+v", d)
	}
}

func TestFetchDaemonDown(t *testing.T) {
	r := &fakeRunner{out: map[string]tailscalecli.Output{
		"status --json": {Stderr: []byte("failed to connect to local tailscaled; it doesn't appear to be running (sudo systemctl start tailscaled ?)\n"), Code: 1},
	}}
	d := fetch(t, New(Deps{CLI: r}), url.Values{"detail": {"1"}}, false)
	if d.Daemon != "stopped" || d.Peers == nil || d.Health == nil || d.Prefs != nil {
		t.Fatalf("daemon down %+v", d)
	}
	// 그 밖의 실패는 오류이고 stderr를 담지 않는다.
	r.out["status --json"] = tailscalecli.Output{Stderr: []byte("To authenticate, visit https://login.example.com/a/1\n"), Code: 1}
	_, err := New(Deps{CLI: r}).Fetch(context.Background(), addons.Request{Admin: true, Query: url.Values{}})
	if err == nil || strings.Contains(err.Error(), "login.example.com") {
		t.Fatalf("err %v", err)
	}
}

// 입력이 없는 Deps(시험용 레지스트리 등)도 패닉하지 않고 오류로 끝난다.
func TestZeroDeps(t *testing.T) {
	a := New(Deps{})
	if _, err := a.Fetch(context.Background(), addons.Request{Admin: true, Query: url.Values{"detail": {"1"}}}); err == nil {
		t.Fatal("fetch without a CLI")
	}
	if _, err := a.Actions["ping"].Query(context.Background(), addons.ActionRequest{Admin: true, Target: "100.101.102.110"}); err == nil {
		t.Fatal("ping without a CLI")
	}
}

// fakeRoot는 부른 root 연산과 인자를 남기는 RootCaller다.
type fakeRoot struct {
	action string
	params any
	res    proto.TailscaleUpResult
	err    error
}

func (f *fakeRoot) Run(_ context.Context, action string, params, out any) error {
	f.action, f.params = action, params
	if f.err != nil {
		return f.err
	}
	if p, ok := out.(*proto.TailscaleUpResult); ok {
		*p = f.res
	}
	return nil
}

func TestConnectAndSimple(t *testing.T) {
	a := New(Deps{CLI: runningRunner(t)})
	root := &fakeRoot{res: proto.TailscaleUpResult{BackendState: "NeedsLogin", AuthURL: "https://login.example.com/a/9"}}
	res, err := a.Actions["connect"].Query(context.Background(), addons.ActionRequest{Admin: true, Root: root})
	if err != nil || res != (api.TailscaleConnectResult{BackendState: "NeedsLogin", AuthURL: "https://login.example.com/a/9"}) ||
		root.action != proto.ActionTailscaleUp {
		t.Fatalf("connect %+v %v %s", res, err, root.action)
	}
	for name, action := range map[string]string{"disconnect": proto.ActionTailscaleDown, "logout": proto.ActionTailscaleLogout} {
		if err := a.Actions[name].Run(context.Background(), addons.ActionRequest{Admin: true, Root: root}); err != nil || root.action != action {
			t.Fatalf("%s: %v %s", name, err, root.action)
		}
	}
	// 도우미 오류(조작 오류)는 그대로 돌려준다.
	root.err = &addons.ActionError{Status: http.StatusForbidden, Code: api.ErrElevationRequired}
	if err := a.Actions["disconnect"].Run(context.Background(), addons.ActionRequest{Admin: true, Root: root}); !errors.Is(err, root.err) {
		t.Fatalf("err %v", err)
	}
	if err := a.Actions["logout"].Run(context.Background(), addons.ActionRequest{Admin: true}); err == nil {
		t.Fatal("ran without a root caller")
	}
	// 로그인 주소는 https 주소만 넘긴다.
	for _, u := range []string{"javascript:alert(1)", "http://login.example.com/a/1", "https://user@login.example.com/a/1", "/a/1"} {
		root := &fakeRoot{res: proto.TailscaleUpResult{BackendState: "NeedsLogin", AuthURL: u}}
		var ae *addons.ActionError
		if _, err := a.Actions["connect"].Query(context.Background(), addons.ActionRequest{Admin: true, Root: root}); !errors.As(err, &ae) || ae.Code != api.ErrTailscaleFailed {
			t.Errorf("%q: %v", u, err)
		}
	}
}

func TestApply(t *testing.T) {
	a := New(Deps{CLI: runningRunner(t)})
	apply := func(input string) (*fakeRoot, error) {
		root := &fakeRoot{}
		err := a.Actions["apply"].Run(context.Background(), addons.ActionRequest{Admin: true, Root: root, Input: json.RawMessage(input)})
		return root, err
	}
	root, err := apply(`{"hostname":"nas-2","exitNode":"100.101.102.120","exitNodeAllowLanAccess":true,"advertiseRoutes":["10.20.0.0/16"]}`)
	if err != nil || root.action != proto.ActionTailscaleSet {
		t.Fatalf("apply %v %s", err, root.action)
	}
	p := root.params.(proto.TailscaleSetParams)
	if *p.Hostname != "nas-2" || *p.ExitNode != "100.101.102.120" || !slices.Equal(*p.AdvertiseRoutes, []string{"10.20.0.0/16"}) || p.SSH != nil {
		t.Fatalf("params %+v", p)
	}
	for _, input := range []string{
		``,
		`{}`,
		`{"hostname":"Bad Name"}`,
		`{"ssh":true,"extra":1}`,
		`{"ssh":true} {"ssh":false}`,
		`{"advertiseRoutes":["0.0.0.0/0"]}`,
		`{"exitNode":"100.101.102.110"}`, // 출구 노드로 쓸 수 없는 기기
		`{"exitNode":"100.101.102.120","advertiseExitNode":true}`,
	} {
		root, err := apply(input)
		var ae *addons.ActionError
		if !errors.As(err, &ae) || ae.Status != http.StatusBadRequest || root.action != "" {
			t.Errorf("%q: %v %s", input, err, root.action)
		}
	}
}

func TestPing(t *testing.T) {
	r := runningRunner(t)
	a := New(Deps{CLI: r})
	ping := func(target string) (any, error) {
		return a.Actions["ping"].Query(context.Background(), addons.ActionRequest{Admin: true, Target: target})
	}
	res, err := ping("100.101.102.111")
	if err != nil || len(res.(api.TailscalePingResult).Replies) != 1 {
		t.Fatalf("ping %+v %v", res, err)
	}
	for _, target := range []string{"", "192.168.10.30", "100.101.102.103", "100.101.102.200", "fd7a:115c:a1e0::6f01%eth0", "-c"} {
		if _, err := ping(target); !errors.Is(err, addons.ErrInvalidTarget) {
			t.Errorf("%q: %v", target, err)
		}
	}
	// 연결되지 않았으면 보내지 않는다(로그아웃 상태의 ping 출력에는 로그인 주소가 있다).
	r.out["status --json"] = tailscalecli.Output{Stdout: fixture(t, "status-stopped.json")}
	r.calls = nil
	var ae *addons.ActionError
	if _, err := ping("100.101.102.111"); !errors.As(err, &ae) || ae.Code != api.ErrTailscaleUnavailable || slices.ContainsFunc(r.calls, func(c string) bool { return strings.HasPrefix(c, "ping") }) {
		t.Fatalf("stopped: %v %v", err, r.calls)
	}
}
