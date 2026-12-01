package main

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"
)

// 백엔드 상태(ipn.State 이름).
const (
	stateRunning    = "Running"
	stateStopped    = "Stopped"
	stateNeedsLogin = "NeedsLogin"
	stateNoState    = "NoState"
)

// loginDelay는 로그인 주소를 발급한 뒤 로그인을 마친 것으로 볼 때까지의 시간이다.
const loginDelay = 8 * time.Second

// state는 state.json에 두는 가짜 tailscaled 상태다.
type state struct {
	// Started는 fake-init 시각이다. 기기별 주고받은 바이트를 여기서부터 늘린다.
	Started time.Time
	Backend string
	// LoggedIn은 제어 서버에 로그인한 적이 있는지다(ControlURL이 있음). 없으면 up이 되돌림 검사를 하지 않는다.
	LoggedIn bool
	// AuthURL과 LoginAt은 발급한 로그인 주소와 그 시각이다. LoginAt + loginDelay가 지나면 로그인을 마친다.
	AuthURL string `json:",omitempty"`
	LoginAt time.Time
	// LoginCount는 지금까지 발급한 로그인 주소 수다(주소를 매번 새로 만든다).
	LoginCount int
	// DaemonDown이면 모든 명령이 tailscaled에 닿지 못한다.
	DaemonDown bool `json:",omitempty"`
	// Prefs는 get --json과 같은 이름·형식의 설정이다(불 또는 문자열).
	Prefs map[string]any
	// HiddenUpPrefs는 get --json이 알려 주지 않는 up 설정이다(advertise-tags, login-server). 비어 있지 않으면 up이
	// 그 플래그도 적으라고 거절한다.
	HiddenUpPrefs map[string]string `json:",omitempty"`
	// ApprovedRoutes는 관리 콘솔에서 승인한 서브넷 경로이고, ApprovedExitNode는 출구 노드 승인이다.
	ApprovedRoutes   []string `json:",omitempty"`
	ApprovedExitNode bool     `json:",omitempty"`
	// Serve는 serve·funnel status --json이 낼 설정(ipn.ServeConfig)이다.
	Serve         json.RawMessage `json:",omitempty"`
	Health        []string        `json:",omitempty"`
	LatestVersion string          `json:",omitempty"`
}

// prefDefaults는 get --json의 키와 Linux 기본값이다. 값의 타입(불, 문자열)이 플래그의 타입이다.
var prefDefaults = map[string]any{
	"accept-dns":                    true,
	"accept-routes":                 false,
	"advertise-connector":           false,
	"advertise-exit-node":           false,
	"advertise-routes":              "",
	"auto-update":                   false,
	"exit-node":                     "",
	"exit-node-allow-lan-access":    false,
	"hostname":                      "",
	"netfilter-mode":                "on",
	"nickname":                      "",
	"operator":                      "",
	"relay-server-port":             "",
	"relay-server-static-endpoints": "",
	"report-posture":                false,
	"shields-up":                    false,
	"snat-subnet-routes":            true,
	"ssh":                           false,
	"stateful-filtering":            false,
	"update-check":                  true,
	"webclient":                     false,
}

// upPrefs는 tailscale up 플래그이기도 한 설정이다(되돌림 검사 대상). 나머지 설정은 set에만 있고, up이 로그인하면
// 기본값으로 돌아간다.
var upPrefs = []string{"accept-dns", "accept-routes", "advertise-connector", "advertise-exit-node", "advertise-routes",
	"exit-node", "exit-node-allow-lan-access", "hostname", "netfilter-mode", "operator", "report-posture", "shields-up",
	"snat-subnet-routes", "ssh", "stateful-filtering"}

func defaultPrefs() map[string]any { return maps.Clone(prefDefaults) }

func (st *state) str(name string) string {
	s, _ := st.Prefs[name].(string)
	return s
}

func (st *state) flag(name string) bool {
	b, _ := st.Prefs[name].(bool)
	return b
}

// 합성 테일넷. 도메인·주소는 예시용 값이다(ts.net 접미사는 화면이 관리 콘솔 링크를 보이는지 시험하려고 둔다).
const (
	tailnetName   = "demo@example.com"
	magicDNS      = "tailnet-demo.ts.net"
	selfOSName    = "maru-nas"
	selfIPv4      = "100.101.102.103"
	selfIPv6      = "fd7a:115c:a1e0::6501"
	fakeVersion   = "1.104.7-tfake0000-gfake0000"
	ownerUserID   = 1001
	friendUserID  = 1002
	derpHome      = "tok"
	fakeQRDataURL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg=="
)

// fakePeer는 테일넷의 다른 기기다(고정 표).
type fakePeer struct {
	name, os   string
	v4, v6     string
	online     bool
	endpoint   string // 직접 연결 주소. 비면 DERP 중계만
	relay      string
	exitOption bool
	routes     []string
	tags       []string
	user       int64
	lastSeen   time.Duration // 오프라인 기기가 마지막으로 보인 때(지금으로부터)
	latency    time.Duration
	rxRate     int64 // 초당 받은 바이트(합성 카운터)
	txRate     int64
}

var peers = []fakePeer{
	{name: "laptop", os: "macOS", v4: "100.101.102.110", v6: "fd7a:115c:a1e0::6e01", online: true,
		endpoint: "192.168.10.30:41641", relay: derpHome, user: ownerUserID, latency: 4 * time.Millisecond,
		rxRate: 2400, txRate: 9100},
	{name: "phone", os: "iOS", v4: "100.101.102.111", v6: "fd7a:115c:a1e0::6f01", online: true,
		relay: derpHome, user: ownerUserID, latency: 38 * time.Millisecond, rxRate: 300, txRate: 800},
	{name: "vps-exit", os: "linux", v4: "100.101.102.120", v6: "fd7a:115c:a1e0::7801", online: true,
		endpoint: "203.0.113.40:41641", relay: "sea", exitOption: true, user: ownerUserID,
		latency: 92 * time.Millisecond, rxRate: 120, txRate: 60},
	{name: "pi-router", os: "linux", v4: "100.101.102.130", v6: "fd7a:115c:a1e0::8201", online: true,
		endpoint: "198.51.100.77:41641", relay: derpHome, routes: []string{"192.168.50.0/24"}, user: ownerUserID,
		latency: 11 * time.Millisecond, rxRate: 40, txRate: 25},
	{name: "office-pc", os: "windows", v4: "100.101.102.140", v6: "fd7a:115c:a1e0::8c01", online: false,
		relay: derpHome, user: ownerUserID, lastSeen: 3*24*time.Hour + 2*time.Hour},
	{name: "backup-box", os: "linux", v4: "100.101.102.150", v6: "fd7a:115c:a1e0::9601", online: true,
		relay: "sea", tags: []string{"tag:backup"}, user: friendUserID, latency: 54 * time.Millisecond,
		rxRate: 15, txRate: 4000},
}

func peerByIP(ip string) (fakePeer, bool) {
	for _, p := range peers {
		if p.v4 == ip || p.v6 == ip {
			return p, true
		}
	}
	return fakePeer{}, false
}

func peerByName(name string) (fakePeer, bool) {
	for _, p := range peers {
		if p.name == name || p.name+"."+magicDNS == strings.TrimSuffix(name, ".") {
			return p, true
		}
	}
	return fakePeer{}, false
}

// nodeKey는 이름에서 만든 합성 노드 키다.
func nodeKey(name string) string {
	return fmt.Sprintf("nodekey:%x", sha256.Sum256([]byte("faketailscale "+name)))
}

func stableID(name string) string {
	return fmt.Sprintf("nFake%x", sha256.Sum256([]byte("id "+name)))[:12] + "CNTRL"
}

// 시나리오 이름.
const (
	scenarioRunning    = "running"
	scenarioNeedsLogin = "needs-login"
	scenarioTagged     = "needs-login-tagged"
	scenarioFresh      = "fresh"
	scenarioStopped    = "stopped"
	scenarioDaemonDown = "daemon-down"
	scenarioExitNode   = "exit-node"
	scenarioFunnel     = "funnel"
)

var scenarioNames = []string{scenarioRunning, scenarioNeedsLogin, scenarioTagged, scenarioFresh, scenarioStopped,
	scenarioDaemonDown, scenarioExitNode, scenarioFunnel}

// newState는 시나리오의 처음 상태다.
//
//   - running: 로그인해 연결됨. 서브넷 경로 하나를 광고해 승인받았고, 새 버전이 있다
//   - needs-login: 로그인한 적이 있지만 로그아웃됨. 기본값이 아닌 설정이 있어 up이 모든 설정을 적어야 한다
//   - needs-login-tagged: needs-login에 get이 알려 주지 않는 광고 태그가 있어 대시보드에서 로그인할 수 없다
//   - fresh: 처음 설치(로그인한 적 없음)
//   - stopped: 로그인했지만 연결을 끊음
//   - daemon-down: tailscaled가 멈춤
//   - exit-node: running에 출구 노드 사용과 건강 경고를 더함
//   - funnel: running에 serve·Funnel 설정을 더함
func newState(scenario string, now time.Time) (*state, error) {
	st := &state{
		Started:        now.UTC().Truncate(time.Second),
		Backend:        stateRunning,
		LoggedIn:       true,
		Prefs:          defaultPrefs(),
		ApprovedRoutes: []string{"192.168.10.0/24"},
		LatestVersion:  "1.106.2",
	}
	st.Prefs["advertise-routes"] = "192.168.10.0/24"
	st.Prefs["auto-update"] = true
	switch scenario {
	case scenarioRunning:
	case scenarioNeedsLogin, scenarioTagged:
		st.Backend = stateNeedsLogin
		st.Prefs["hostname"] = "maru-nas"
		st.Prefs["webclient"] = true
		if scenario == scenarioTagged {
			st.HiddenUpPrefs = map[string]string{"advertise-tags": "tag:nas"}
		}
	case scenarioFresh:
		st.Backend = stateNeedsLogin
		st.LoggedIn = false
		st.Prefs = defaultPrefs()
		st.ApprovedRoutes = nil
	case scenarioStopped:
		st.Backend = stateStopped
	case scenarioDaemonDown:
		st.DaemonDown = true
	case scenarioExitNode:
		st.Prefs["exit-node"] = "100.101.102.120"
		st.Prefs["exit-node-allow-lan-access"] = true
		st.Health = []string{"Some peers are advertising routes but --accept-routes is false"}
	case scenarioFunnel:
		host := selfOSName + "." + magicDNS + ":443"
		serve := map[string]any{
			"TCP":         map[string]any{"443": map[string]any{"HTTPS": true}},
			"Web":         map[string]any{host: map[string]any{"Handlers": map[string]any{"/": map[string]any{"Proxy": "http://127.0.0.1:8080"}}}},
			"AllowFunnel": map[string]any{host: true},
		}
		b, _ := json.Marshal(serve)
		st.Serve = b
	default:
		return nil, fmt.Errorf("unknown scenario %q (%s)", scenario, strings.Join(scenarioNames, ", "))
	}
	return st, nil
}

// advance는 시간이 지나 바뀌는 상태를 반영한다. 로그인 주소를 발급하고 loginDelay가 지났으면 로그인을 마친다.
func (st *state) advance(now time.Time) {
	if st.Backend == stateNeedsLogin && st.AuthURL != "" && now.Sub(st.LoginAt) >= loginDelay {
		st.Backend = stateRunning
		st.LoggedIn = true
		st.AuthURL = ""
		st.LoginAt = time.Time{}
	}
}

// advertised는 광고 중인 서브넷 경로다(출구 노드 경로는 빼고).
func (st *state) advertised() []string {
	var out []string
	for r := range strings.SplitSeq(st.str("advertise-routes"), ",") {
		if r = strings.TrimSpace(r); r != "" && r != "0.0.0.0/0" && r != "::/0" {
			out = append(out, r)
		}
	}
	return out
}

// primaryRoutes는 광고 중이고 승인받은 경로다(status의 Self.PrimaryRoutes).
func (st *state) primaryRoutes() []string {
	var out []string
	for _, r := range st.advertised() {
		if slices.Contains(st.ApprovedRoutes, r) {
			out = append(out, r)
		}
	}
	return out
}

// hostName은 이 기기의 호스트 이름이다. 설정이 비면 OS 호스트 이름이다.
func (st *state) hostName() string {
	if h := st.str("hostname"); h != "" {
		return h
	}
	return selfOSName
}

// dnsLabel은 호스트 이름에서 제어 서버가 만드는 DNS 이름의 첫 라벨이다(소문자, 허용하지 않는 글자는 -).
func dnsLabel(host string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(host) {
		if r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '-' {
			b.WriteRune(r)
		} else {
			b.WriteByte('-')
		}
	}
	return strings.Trim(b.String(), "-")
}
