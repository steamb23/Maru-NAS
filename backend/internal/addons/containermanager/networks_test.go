package containermanager

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"maru/backend/internal/addons"
	"maru/backend/internal/api"
	"maru/backend/internal/omv"
	"maru/backend/internal/omv/omvfake"
)

// networkList는 Compose.getNetworks 응답의 합성 값이다(compose.inc 8.2.7: IPAM 설정마다 "<br>", 컨테이너는 "이름 (IP)").
const networkList = `{"total": 5, "data": [
  {"name": "lan", "driver": "macvlan", "subnet": "192.0.2.0/24<br>2001:db8:10::/64", "gateway": "192.0.2.1<br>2001:db8:10::1",
   "parent": "eth0", "mode": "bridge", "containers": ["web (192.0.2.80)"]},
  {"name": "bridge", "driver": "bridge", "subnet": "10.88.0.0/16", "gateway": "10.88.0.1", "parent": "", "mode": "",
   "containers": ["standalone", "web (10.88.0.2)", "bad name (10.88.0.3)", "web (10.88.0.2)", "-f", "/slash (not-an-ip)"]},
  {"name": "none", "driver": "null", "subnet": "", "gateway": "", "parent": "", "mode": "", "containers": []},
  {"name": "empty", "driver": "bridge", "subnet": "", "gateway": "", "containers": null},
  {"name": "", "driver": "bridge"}
]}`

func TestParseNetworkList(t *testing.T) {
	containers := []api.ComposeContainerInfo{
		{Name: "standalone", State: "exited", Networks: []string{"bridge"}},
		{Name: "web", State: "running", Networks: []string{"bridge"}},
	}
	res, err := ParseNetworkList(json.RawMessage(networkList), containers)
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, n := range res.Networks {
		names = append(names, n.Name)
	}
	if !slices.Equal(names, []string{"bridge", "empty", "lan", "none"}) {
		t.Fatalf("names = %v", names)
	}
	bridge, empty, lan, none := res.Networks[0], res.Networks[1], res.Networks[2], res.Networks[3]
	// 이름이 형식에 맞지 않는 항목, 겹친 항목은 버리고, 주소가 아닌 IP는 비운다.
	wantMembers := []api.ComposeNetworkMember{
		{Name: "slash", State: "unknown"},
		{Name: "standalone", State: "exited"},
		{Name: "web", IPAddress: "10.88.0.2", State: "running"},
	}
	if !bridge.Builtin || !reflect.DeepEqual(bridge.Members, wantMembers) || !slices.Equal(bridge.Subnets, []string{"10.88.0.0/16"}) {
		t.Errorf("bridge = %+v", bridge)
	}
	if lan.Builtin || lan.Parent != "eth0" || lan.Mode != "bridge" ||
		!slices.Equal(lan.Subnets, []string{"192.0.2.0/24", "2001:db8:10::/64"}) || !slices.Equal(lan.Gateways, []string{"192.0.2.1", "2001:db8:10::1"}) {
		t.Errorf("lan = %+v", lan)
	}
	if !none.Builtin || len(none.Subnets) != 0 || none.Members == nil || len(none.Members) != 0 {
		t.Errorf("none = %#v", none)
	}
	if empty.Members == nil || empty.Subnets == nil || empty.Gateways == nil {
		t.Errorf("empty = %#v", empty)
	}
	if len(res.Containers) != 2 || res.Containers[1].Name != "web" || !slices.Equal(res.Containers[1].Networks, []string{"bridge"}) {
		t.Errorf("containers = %+v", res.Containers)
	}
	if _, err := ParseNetworkList(json.RawMessage(`{"data": "x"}`), nil); err == nil {
		t.Error("bad list accepted")
	}
}

func TestParseNetworkInterfaces(t *testing.T) {
	for _, raw := range []string{
		`{"total": 3, "data": ["eth1", "eth0.20", "eth0", "bad name", "eth0", "a;b", "averyveryverylongname0"]}`,
		// Docker가 만든 장치는 상위 후보가 아니다(OMV는 veth를 빼지 않는다).
		`{"total": 6, "data": ["vethac25e1c", "eth0", "docker0", "br-9a6b35904f51", "eth0.20", "eth1"]}`,
		// array_diff가 남긴 키 사이 틈 때문에 PHP가 객체로 줄 수 있다.
		`{"total": 3, "data": {"0": "eth0", "2": "eth0.20", "3": "eth1"}}`,
	} {
		res, err := ParseNetworkInterfaces(json.RawMessage(raw))
		if err != nil || !slices.Equal(res.Interfaces, []string{"eth0", "eth0.20", "eth1"}) {
			t.Errorf("%s: %+v %v", raw, res, err)
		}
	}
	// 사용자가 만든 호스트 브리지는 남긴다.
	if res, _ := ParseNetworkInterfaces(json.RawMessage(`{"data": ["br0", "br-lan", "vethernet"]}`)); !slices.Equal(res.Interfaces, []string{"br-lan", "br0", "vethernet"}) {
		t.Errorf("host bridges = %v", res.Interfaces)
	}
	if res, err := ParseNetworkInterfaces(json.RawMessage(`{"total": 0, "data": []}`)); err != nil || res.Interfaces == nil || len(res.Interfaces) != 0 {
		t.Errorf("empty = %#v %v", res, err)
	}
	if _, err := ParseNetworkInterfaces(json.RawMessage(`{"data": 1}`)); err == nil {
		t.Error("bad data accepted")
	}
}

const networkInspectOutput = `[
    {
        "Name": "lan",
        "Id": "aaaa",
        "Created": "2026-11-26T09:00:00.123456789+09:00",
        "Scope": "local",
        "Driver": "macvlan",
        "EnableIPv6": true,
        "IPAM": {"Driver": "default", "Options": {}, "Config": [
            {"Subnet": "192.0.2.0/24", "Gateway": "192.0.2.1", "IPRange": "192.0.2.128/25", "AuxiliaryAddresses": {"router": "192.0.2.2", "nas": "192.0.2.3"}},
            {"Subnet": "2001:db8:10::/64", "Gateway": "2001:db8:10::1"}
        ]},
        "Internal": false,
        "Attachable": true,
        "Containers": {
            "cccc": {"Name": "web", "EndpointID": "x", "MacAddress": "02:42:0a:00:00:02", "IPv4Address": "192.0.2.80/24", "IPv6Address": ""},
            "bbbb": {"Name": "db", "EndpointID": "y", "MacAddress": "02:42:0a:00:00:03", "IPv4Address": "192.0.2.81/24", "IPv6Address": "2001:db8:10::5/64"}
        },
        "Options": {"parent": "eth0", "macvlan_mode": "bridge"},
        "Labels": {"b": "2", "a": "1"}
    }
]
`

func TestParseNetworkInspect(t *testing.T) {
	d := ParseNetworkInspect("docker network inspect lan\n\n"+networkInspectOutput, false)
	if !d.Parsed || d.Name != "lan" || d.ID != "aaaa" || d.Driver != "macvlan" || d.Scope != "local" || !d.IPv6 || d.Internal ||
		!d.Attachable || d.Created != "2026-11-26T00:00:00Z" {
		t.Fatalf("detail = %+v", d)
	}
	wantIPAM := []api.ComposeNetworkIPAM{
		{Subnet: "192.0.2.0/24", Gateway: "192.0.2.1", IPRange: "192.0.2.128/25",
			AuxAddresses: []api.ComposeKeyValue{{Name: "nas", Value: "192.0.2.3"}, {Name: "router", Value: "192.0.2.2"}}},
		{Subnet: "2001:db8:10::/64", Gateway: "2001:db8:10::1", AuxAddresses: []api.ComposeKeyValue{}},
	}
	if !reflect.DeepEqual(d.IPAM, wantIPAM) {
		t.Errorf("ipam = %+v", d.IPAM)
	}
	if !reflect.DeepEqual(d.Options, []api.ComposeKeyValue{{Name: "macvlan_mode", Value: "bridge"}, {Name: "parent", Value: "eth0"}}) ||
		!reflect.DeepEqual(d.Labels, []api.ComposeKeyValue{{Name: "a", Value: "1"}, {Name: "b", Value: "2"}}) {
		t.Errorf("options %+v labels %+v", d.Options, d.Labels)
	}
	if len(d.Endpoints) != 2 || d.Endpoints[0].Name != "db" || d.Endpoints[0].IPv6Address != "2001:db8:10::5/64" || d.Endpoints[1].MacAddress != "02:42:0a:00:00:02" {
		t.Errorf("endpoints = %+v", d.Endpoints)
	}
	if !strings.HasPrefix(d.Raw, "docker network inspect lan") {
		t.Errorf("raw = %q", d.Raw[:20])
	}
	for _, tc := range []struct {
		text string
		cut  bool
	}{{networkInspectOutput, true}, {"Error: no such network", false}, {"[]", false}} {
		d := ParseNetworkInspect(tc.text, tc.cut)
		if d.Parsed || d.Raw == "" || d.IPAM == nil || d.Endpoints == nil {
			t.Errorf("%q: %+v", tc.text[:min(len(tc.text), 12)], d)
		}
	}
}

func TestNetworkDockerOutput(t *testing.T) {
	msg := "Failed to execute command 'export LC_ALL=C.UTF-8; docker network create --driver 'macvlan' 'cams' 2>&1' with exit code '1': " +
		"Error response from daemon: -o parent interface was not found on the host: eht0\nsecond line"
	if got := dockerOutput(msg); got != "Error response from daemon: -o parent interface was not found on the host: eht0\nsecond line" {
		t.Errorf("output = %q", got)
	}
	// 백그라운드 메서드(doDockerNetworkCmd)는 execBgProc 안에서 종료 코드 없이 던진다.
	bg := "Failed to execute command 'export LC_ALL=C.UTF-8; export LANGUAGE=; docker network rm media_net 2>&1': " +
		"Error response from daemon: error while removing network: network media_net id 0123 has active endpoints"
	if got := dockerOutput(bg); got != "Error response from daemon: error while removing network: network media_net id 0123 has active endpoints" {
		t.Errorf("background = %q", got)
	}
	if got := dockerOutput("Invalid RPC parameters."); got != "Invalid RPC parameters." {
		t.Errorf("plain = %q", got)
	}
	if got := networkSyncOutput(json.RawMessage(`["a", "b"]`)); got != "a\nb" {
		t.Errorf("lines = %q", got)
	}
	if got := networkSyncOutput(json.RawMessage(`null`)); got != "" {
		t.Errorf("null = %q", got)
	}
}

func TestValidNetworkName(t *testing.T) {
	for _, ok := range []string{"lan", "media_net", "a.b-c", "A1"} {
		if !ValidNetworkName(ok) {
			t.Errorf("%q rejected", ok)
		}
	}
	for _, bad := range []string{"", "-f", ".x", "a b", "a;b", "a$(id)", "a`id`", "a|b", "a&b", "a\nb", "a/b", strings.Repeat("a", 129)} {
		if ValidNetworkName(bad) {
			t.Errorf("%q accepted", bad)
		}
	}
}

// IPv4만, 영역(%…)과 IPv4에 대응한 IPv6은 받지 않는다. doNetworkConnect가 --ip=<값>을 이스케이프하지 않는다.
func TestParseNetworkIPv4(t *testing.T) {
	if a, ok := parseNetworkIPv4("192.0.2.10"); !ok || a.String() != "192.0.2.10" {
		t.Errorf("ok = %v %v", a, ok)
	}
	for _, bad := range []string{"", "192.0.2.300", "192.0.2.1/24", "::ffff:192.0.2.1", "fe80::1%eth0", "fe80::1%x;id", "2001:db8::1", " 192.0.2.1", "192.0.2.1;id"} {
		if _, ok := parseNetworkIPv4(bad); ok {
			t.Errorf("%q accepted", bad)
		}
	}
	if _, ok := parseNetworkIPv6("fe80::1%x;id"); ok {
		t.Error("zoned IPv6 accepted")
	}
	// netip는 영역을 그대로 다시 쓴다. 그래서 영역이 있는 주소는 받지 않아야 한다.
	if a := netip.MustParseAddr("fe80::1%x;id"); !strings.Contains(a.String(), ";id") {
		t.Errorf("zone = %q", a.String())
	}
}

func TestNetworkCreateParams(t *testing.T) {
	p, err := NetworkCreateParams("cams", api.ComposeNetworkInput{
		Driver: "macvlan", Parent: "eth0.30", Mode: "private",
		Subnet: "10.30.0.0/24", Gateway: "10.30.0.1", IPRange: "10.30.0.64/26",
		IPv6: true, Subnet6: "2001:db8:30::/64", Gateway6: "2001:db8:30::1", AuxAddresses: " nvr = 10.30.0.2 ,, v6=2001:db8:30::2",
	})
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]any{
		"name": "cams", "driver": "macvlan", "internal": false, "parentnetwork": "eth0.30", "macvlanmode": "private", "ipvlanmode": "",
		"ipv6": true, "subnet": "10.30.0.0/24", "gateway": "10.30.0.1", "subnet6": "2001:db8:30::/64", "gateway6": "2001:db8:30::1",
		"iprange": "10.30.0.64/26", "auxaddress": "nvr=10.30.0.2,v6=2001:db8:30::2",
	}
	if !reflect.DeepEqual(p, want) {
		t.Errorf("params = %v", p)
	}
	// 빈 값도 모든 키를 보낸다.
	p, err = NetworkCreateParams("plain", api.ComposeNetworkInput{Driver: "bridge", Internal: true})
	if err != nil || len(p) != len(want) || p["internal"] != true || p["subnet"] != "" || p["auxaddress"] != "" {
		t.Errorf("plain = %v %v", p, err)
	}
	if p, err := NetworkCreateParams("v", api.ComposeNetworkInput{Driver: "ipvlan", Parent: "eth1", Mode: "l3"}); err != nil || p["ipvlanmode"] != "l3" || p["macvlanmode"] != "" {
		t.Errorf("ipvlan = %v %v", p, err)
	}

	bad := map[string]api.ComposeNetworkInput{
		"overlay":           {Driver: "overlay"},
		"empty driver":      {},
		"bridge parent":     {Driver: "bridge", Parent: "eth0"},
		"bridge mode":       {Driver: "bridge", Mode: "l2"},
		"macvlan internal":  {Driver: "macvlan", Parent: "eth0", Internal: true},
		"macvlan no parent": {Driver: "macvlan"},
		"parent shell":      {Driver: "macvlan", Parent: "eth0;id"},
		"parent long":       {Driver: "macvlan", Parent: "abcdefghijklmnop"},
		"ipvlan mode":       {Driver: "ipvlan", Parent: "eth0", Mode: "bridge"},
		"macvlan mode":      {Driver: "macvlan", Parent: "eth0", Mode: "l2"},
		"subnet host bits":  {Driver: "bridge", Subnet: "10.30.0.5/24"},
		"subnet v6":         {Driver: "bridge", Subnet: "2001:db8::/64"},
		"subnet garbage":    {Driver: "bridge", Subnet: "10.30.0.0/24; id"},
		"gateway outside":   {Driver: "bridge", Subnet: "10.30.0.0/24", Gateway: "192.0.2.1"},
		"gateway no subnet": {Driver: "bridge", Gateway: "10.30.0.1"},
		"gateway v6":        {Driver: "bridge", Subnet: "10.30.0.0/24", Gateway: "::ffff:10.30.0.1"},
		"range outside":     {Driver: "bridge", Subnet: "10.30.0.0/24", IPRange: "10.31.0.0/26"},
		"range wider":       {Driver: "bridge", Subnet: "10.30.0.0/24", IPRange: "10.30.0.0/16"},
		"range no subnet":   {Driver: "bridge", IPRange: "10.30.0.0/26"},
		"v6 without flag":   {Driver: "bridge", Subnet6: "2001:db8::/64"},
		"v6 gateway zone":   {Driver: "bridge", IPv6: true, Subnet6: "fe80::/64", Gateway6: "fe80::1%eth0"},
		"v6 gateway out":    {Driver: "bridge", IPv6: true, Subnet6: "2001:db8::/64", Gateway6: "2001:db9::1"},
		"v6 subnet v4":      {Driver: "bridge", IPv6: true, Subnet6: "10.0.0.0/8"},
		"aux no subnet":     {Driver: "bridge", AuxAddresses: "a=10.30.0.2"},
		"aux outside":       {Driver: "bridge", Subnet: "10.30.0.0/24", AuxAddresses: "a=10.31.0.2"},
		"aux no name":       {Driver: "bridge", Subnet: "10.30.0.0/24", AuxAddresses: "10.30.0.2"},
		"aux bad name":      {Driver: "bridge", Subnet: "10.30.0.0/24", AuxAddresses: "a b=10.30.0.2"},
		"aux shell":         {Driver: "bridge", Subnet: "10.30.0.0/24", AuxAddresses: "a=10.30.0.2;id"},
		"aux twice":         {Driver: "bridge", Subnet: "10.30.0.0/24", AuxAddresses: "a=10.30.0.2,a=10.30.0.3"},
	}
	for name, in := range bad {
		if _, err := NetworkCreateParams("x", in); !errors.Is(err, errNetworkInput) {
			t.Errorf("%s: %v", name, err)
		}
	}
	many := make([]string, maxNetworkAux+1)
	for i := range many {
		many[i] = "h" + string(rune('a'+i)) + "=10.30.0." + string(rune('2'+i%8))
	}
	if _, err := NetworkCreateParams("x", api.ComposeNetworkInput{Driver: "bridge", Subnet: "10.30.0.0/24", AuxAddresses: strings.Join(many, ",")}); err == nil {
		t.Error("too many aux addresses accepted")
	}
	if _, err := NetworkCreateParams("a;b", api.ComposeNetworkInput{Driver: "bridge"}); err == nil {
		t.Error("bad name accepted")
	}
}

// networkTestCaller는 가짜 OMV에 실제 클라이언트로 부르는 RPCCaller다(서버의 rpcCaller처럼 updatelastaccess=false).
type networkTestCaller struct {
	c   *omv.Client
	sid string
	// before가 있으면 호출마다 보내기 전에 부른다(조작 도중 상태가 바뀌는 경우를 흉내 낸다).
	before func(service, method string)
	// after가 있으면 성공한 응답을 그 반환값으로 바꾼다(다른 판의 플러그인이나 실패를 흉내 낸다).
	after func(service, method string, res json.RawMessage) json.RawMessage
}

func (c networkTestCaller) Call(ctx context.Context, service, method string, params any) (json.RawMessage, error) {
	if c.before != nil {
		c.before(service, method)
	}
	res, err := c.c.Call(ctx, omv.Request{SessionID: c.sid, Service: service, Method: method, Params: params, NoTouch: true})
	if err == nil && c.after != nil {
		return c.after(service, method, res.Result), nil
	}
	return res.Result, err
}

// networkTestJobs는 서버 백그라운드 작업이 도는지만 알리는 JobStarter다.
type networkTestJobs struct{ busy bool }

func (j networkTestJobs) Start(context.Context, addons.JobRequest) (string, error) {
	return "", errors.New("not used")
}
func (j networkTestJobs) Busy() bool { return j.busy }

// networkTestEnv는 가짜 OMV에 이은 네트워크 구역이다.
type networkTestEnv struct {
	t           *testing.T
	fake        *omvfake.Server
	rpc         networkTestCaller
	impl        sectionImpl
	invalidated int
}

func newNetworkTestEnv(t *testing.T) *networkTestEnv {
	t.Helper()
	fake := omvfake.New(omvfake.DefaultUsers(), 0)
	srv := httptest.NewServer(fake)
	t.Cleanup(srv.Close)
	client := omv.NewClient(srv.URL, "maru-test")
	lr, err := client.Login(context.Background(), "admin", "admin", "")
	if err != nil {
		t.Fatal(err)
	}
	e := &networkTestEnv{t: t, fake: fake, rpc: networkTestCaller{c: client, sid: lr.SessionID}}
	e.impl = newNetworksSection(sectionEnv{Poll: time.Millisecond, InvalidateAll: func() { e.invalidated++ }})
	return e
}

func (e *networkTestEnv) list() api.ComposeNetworksResponse {
	e.t.Helper()
	out, err := e.impl.Fetch(context.Background(), addons.Request{Admin: true, Refresh: true, Query: url.Values{"view": {"networks"}}, RPC: e.rpc})
	if err != nil {
		e.t.Fatal(err)
	}
	return out.(api.ComposeNetworksResponse)
}

func (e *networkTestEnv) network(name string) (api.ComposeNetwork, bool) {
	return findNetworkByName(e.list().Networks, name)
}

func (e *networkTestEnv) run(action, target string, input any, busy bool) error {
	e.t.Helper()
	req := addons.ActionRequest{Admin: true, Target: target, RPC: e.rpc, Jobs: networkTestJobs{busy}}
	if input != nil {
		req.Input, _ = json.Marshal(input)
	}
	a := e.impl.Actions[action]
	if a.Run != nil {
		return a.Run(context.Background(), req)
	}
	_, err := a.Query(context.Background(), req)
	return err
}

func (e *networkTestEnv) query(action, target string) (any, error) {
	return e.impl.Actions[action].Query(context.Background(), addons.ActionRequest{Admin: true, Target: target, RPC: e.rpc, Jobs: networkTestJobs{}})
}

// calls는 가짜 OMV가 받은 Compose.method 호출의 파라미터다.
func (e *networkTestEnv) calls(method string) []string {
	var out []string
	for _, c := range e.fake.Calls() {
		if c.Service == "Compose" && c.Method == method {
			out = append(out, string(c.Params))
		}
	}
	return out
}

// methodsSince는 가짜 OMV가 mark번째 호출 뒤로 받은 Compose 호출의 메서드 이름이다.
func (e *networkTestEnv) methodsSince(mark int) []string {
	var out []string
	for _, c := range e.fake.Calls()[mark:] {
		if c.Service == "Compose" {
			out = append(out, c.Method)
		}
	}
	return out
}

// checkListOrder는 조작이 쓰기 메서드 write 전에 getContainerList를 getNetworks보다 먼저 불렀는지 본다
// (getNetworks는 정지된 컨테이너의 연결을 컨테이너 목록 캐시 파일에서 나이 확인 없이 읽는다).
func checkListOrder(t *testing.T, methods []string, write string) {
	t.Helper()
	c, n, w := slices.Index(methods, "getContainerList"), slices.Index(methods, "getNetworks"), slices.Index(methods, write)
	if c < 0 || n < 0 || w < 0 || c > n || n > w {
		t.Errorf("calls = %v", methods)
	}
}

func networkActionCode(err error) string {
	var ae *addons.ActionError
	if errors.As(err, &ae) {
		return ae.Code
	}
	return ""
}

func networkActionDetail(err error) string {
	var ae *addons.ActionError
	if errors.As(err, &ae) {
		return ae.Detail
	}
	return ""
}

func TestNetworkViewFromOMV(t *testing.T) {
	e := newNetworkTestEnv(t)
	res := e.list()
	if res.RuntimeStopped || len(res.Containers) == 0 {
		t.Fatalf("res = %+v", res)
	}
	byName := map[string]api.ComposeNetwork{}
	for _, n := range res.Networks {
		byName[n.Name] = n
	}
	for _, name := range []string{"bridge", "host", "none", "backend", "cloud_default", "dns_default", "media_default", "lan", "iot_vlan", "media_net"} {
		if _, ok := byName[name]; !ok {
			t.Errorf("missing network %s", name)
		}
	}
	cloud := byName["cloud_default"]
	app := slices.IndexFunc(cloud.Members, func(m api.ComposeNetworkMember) bool { return m.Name == "cloud-app-1" })
	if app < 0 || cloud.Members[app].State != "running" || cloud.Members[app].IPAddress == "" || cloud.Builtin {
		t.Errorf("cloud_default = %+v", cloud)
	}
	// 정지된 컨테이너도 연결돼 있지만 IP가 없다.
	if dns := byName["dns_default"]; len(dns.Members) != 1 || dns.Members[0].State != "exited" || dns.Members[0].IPAddress != "" {
		t.Errorf("dns_default = %+v", dns)
	}
	if lan := byName["lan"]; lan.Driver != "macvlan" || lan.Parent != "eth0" || len(lan.Subnets) != 2 || len(lan.Members) != 1 || lan.Members[0].IPAddress != "192.0.2.80" {
		t.Errorf("lan = %+v", lan)
	}
	if !byName["host"].Builtin || len(byName["media_net"].Members) != 0 {
		t.Errorf("host %+v media_net %+v", byName["host"], byName["media_net"])
	}
	// getNetworks는 파라미터를 검사하지 않으므로 applyFilter가 읽는 키를 모두 보낸다.
	if p := e.calls("getNetworks"); len(p) == 0 || !strings.Contains(p[0], `"sortfield":null`) || !strings.Contains(p[0], `"search":null`) {
		t.Errorf("getNetworks params = %v", p)
	}

	out, err := e.impl.Fetch(context.Background(), addons.Request{Admin: true, Query: url.Values{"view": {"networks"}, "interfaces": {"1"}}, RPC: e.rpc})
	if err != nil || !slices.Equal(out.(api.ComposeNetworkInterfacesResponse).Interfaces, []string{"eth0", "eth0.20", "eth1"}) {
		t.Errorf("interfaces = %+v %v", out, err)
	}
}

func TestNetworkCreate(t *testing.T) {
	e := newNetworkTestEnv(t)
	in := api.ComposeNetworkInput{Driver: "bridge", Subnet: "10.40.0.0/24", Gateway: "10.40.0.1", AuxAddresses: "router=10.40.0.2"}
	clears := len(e.calls("clearCacheFiles"))
	if err := e.run("network-create", "apps", in, false); err != nil {
		t.Fatal(err)
	}
	if n, ok := e.network("apps"); !ok || !slices.Equal(n.Subnets, []string{"10.40.0.0/24"}) {
		t.Errorf("apps = %+v %v", n, ok)
	}
	p := e.calls("setNetwork")
	if len(p) != 1 || !strings.Contains(p[0], `"auxaddress":"router=10.40.0.2"`) || !strings.Contains(p[0], `"iprange":""`) || !strings.Contains(p[0], `"name":"apps"`) {
		t.Errorf("setNetwork params = %v", p)
	}
	if len(e.calls("clearCacheFiles")) <= clears || e.invalidated == 0 {
		t.Error("create did not clear the caches")
	}

	// 이미 있는 이름, 형식이 틀린 이름·입력은 OMV에 보내기 전에 거절한다.
	if err := e.run("network-create", "apps", in, false); networkActionCode(err) != api.ErrComposeNameTaken {
		t.Errorf("taken: %v", err)
	}
	for _, name := range []string{"", "-f", "a;id", "a $(id)", "a`id`", "a|b", "a&b", "a\nb", "a b"} {
		if err := e.run("network-create", name, in, false); !errors.Is(err, addons.ErrInvalidTarget) {
			t.Errorf("%q: %v", name, err)
		}
	}
	for _, bad := range []any{
		api.ComposeNetworkInput{Driver: "bridge", Subnet: "10.41.0.0/24", Gateway: "10.42.0.1"},
		api.ComposeNetworkInput{Driver: "macvlan", Parent: "eth0;reboot"},
		map[string]any{"driver": "bridge", "extra": 1},
	} {
		if err := e.run("network-create", "other", bad, false); !errors.Is(err, addons.ErrInvalidTarget) {
			t.Errorf("%v: %v", bad, err)
		}
	}
	if n := len(e.calls("setNetwork")); n != 1 {
		t.Errorf("setNetwork called %d times", n)
	}

	// docker가 거절하면(OMV는 예외로 알린다) docker 출력만 상세로 보인다.
	err := e.run("network-create", "cams", api.ComposeNetworkInput{Driver: "macvlan", Parent: "eht0"}, false)
	if networkActionCode(err) != api.ErrComposeRejected || !strings.Contains(networkActionDetail(err), "parent interface was not found on the host: eht0") ||
		strings.Contains(networkActionDetail(err), "Failed to execute") || strings.Contains(err.Error(), "eht0") {
		t.Errorf("rejected: %v %q", err, networkActionDetail(err))
	}
	// 종료 코드를 보지 않는 플러그인은 성공으로 돌아오므로 목록을 다시 받아 확인하고 출력을 상세로 보인다.
	e.fake.SetNetworkSilent(true)
	err = e.run("network-create", "cams", api.ComposeNetworkInput{Driver: "bridge", Subnet: "10.40.0.0/25"}, false)
	if networkActionCode(err) != api.ErrComposeRejected || !strings.Contains(networkActionDetail(err), "Pool overlaps") {
		t.Errorf("silent: %v %q", err, networkActionDetail(err))
	}
	if _, ok := e.network("cams"); ok {
		t.Error("cams exists")
	}
	if err := e.run("network-create", "cams", api.ComposeNetworkInput{Driver: "ipvlan", Parent: "eth0.30", Mode: "l2"}, false); err != nil {
		t.Errorf("silent success: %v", err)
	}
	if n, ok := e.network("cams"); !ok || n.Parent != "eth0.30" || n.Mode != "l2" {
		t.Errorf("cams = %+v", n)
	}

	if err := e.run("network-create", "later", in, true); !errors.Is(err, errJobBusy) {
		t.Errorf("busy: %v", err)
	}
}

func TestNetworkRemove(t *testing.T) {
	e := newNetworkTestEnv(t)
	for _, name := range []string{"", "-f", "media_net;id", "media_net $(id)", "no-such-net", "bridge", "host", "none"} {
		if err := e.run("network-remove", name, nil, false); !errors.Is(err, addons.ErrInvalidTarget) {
			t.Errorf("%q: %v", name, err)
		}
	}
	// 컨테이너가 연결돼 있으면(정지된 컨테이너만이라도) 지우지 않는다.
	for _, name := range []string{"cloud_default", "dns_default"} {
		if err := e.run("network-remove", name, nil, false); networkActionCode(err) != api.ErrComposeRejected {
			t.Errorf("%s: %v", name, err)
		}
	}
	if n := len(e.calls("doDockerNetworkCmd")); n != 0 {
		t.Errorf("doDockerNetworkCmd called %d times", n)
	}
	if err := e.run("network-remove", "media_net", nil, true); !errors.Is(err, errJobBusy) {
		t.Errorf("busy: %v", err)
	}
	clears := len(e.calls("clearCacheFiles"))
	mark := len(e.fake.Calls())
	if err := e.run("network-remove", "media_net", nil, false); err != nil {
		t.Fatal(err)
	}
	checkListOrder(t, e.methodsSince(mark), "doDockerNetworkCmd")
	if _, ok := e.network("media_net"); ok {
		t.Error("media_net survived")
	}
	if p := e.calls("doDockerNetworkCmd"); len(p) != 1 || p[0] != `{"command":"rm","name":"media_net"}` {
		t.Errorf("params = %v", p)
	}
	if len(e.calls("clearCacheFiles")) <= clears {
		t.Error("remove did not clear the OMV cache")
	}
}

// docker가 rm을 거절하면(목록을 받은 뒤 rm 전에 실행 중인 컨테이너가 연결된 경우) docker 출력만 상세로 보이고 명령 줄은
// 붙이지 않는다.
func TestNetworkRemoveRejectedByDocker(t *testing.T) {
	e := newNetworkTestEnv(t)
	plain := e.rpc
	e.rpc.before = func(service, method string) {
		if service != "Compose" || method != "doDockerNetworkCmd" {
			return
		}
		params := map[string]string{"command": "connect", "name": "media_net", "container": "web", "ipaddress": ""}
		if _, err := plain.Call(context.Background(), "Compose", "doNetworkConnect", params); err != nil {
			t.Errorf("connect web: %v", err)
		}
	}
	clears := len(e.calls("clearCacheFiles"))
	err := e.run("network-remove", "media_net", nil, false)
	var ae *addons.ActionError
	if !errors.As(err, &ae) || ae.Status != http.StatusUnprocessableEntity || ae.Code != api.ErrComposeRejected {
		t.Fatalf("err = %v", err)
	}
	if !strings.HasPrefix(ae.Detail, "Error response from daemon: error while removing network: network media_net id ") ||
		!strings.HasSuffix(ae.Detail, " has active endpoints") {
		t.Errorf("detail = %q", ae.Detail)
	}
	for _, leak := range []string{"Failed to execute", "docker network rm", "export ", "2>&1"} {
		if strings.Contains(ae.Detail, leak) {
			t.Errorf("detail has %q: %q", leak, ae.Detail)
		}
	}
	if strings.Contains(err.Error(), "active endpoints") {
		t.Errorf("error text has the docker output: %v", err)
	}
	if _, ok := e.network("media_net"); !ok {
		t.Error("media_net was removed")
	}
	if len(e.calls("clearCacheFiles")) <= clears || e.invalidated == 0 {
		t.Error("remove did not clear the caches")
	}
}

// withoutNetworkMembers는 Compose.getNetworks 행에서 containers 키를 뺀다(그 키가 없는 판의 플러그인).
func withoutNetworkMembers(t *testing.T) func(service, method string, res json.RawMessage) json.RawMessage {
	return func(service, method string, res json.RawMessage) json.RawMessage {
		if service != "Compose" || method != "getNetworks" {
			return res
		}
		var list struct {
			Total int              `json:"total"`
			Data  []map[string]any `json:"data"`
		}
		if err := json.Unmarshal(res, &list); err != nil {
			t.Fatal(err)
		}
		for _, row := range list.Data {
			delete(row, "containers")
		}
		b, err := json.Marshal(list)
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
}

// getNetworks가 연결된 컨테이너를 주지 않아도 컨테이너 목록의 network 칸으로 연결을 보고 지우지 않는다.
func TestNetworkRemoveWithoutMemberKey(t *testing.T) {
	e := newNetworkTestEnv(t)
	e.rpc.after = withoutNetworkMembers(t)
	if n, _ := e.network("dns_default"); len(n.Members) != 0 {
		t.Fatalf("dns_default still has members: %+v", n)
	}
	// dns_default에는 정지된 컨테이너(dns-dns-1)만, cloud_default에는 실행 중인 컨테이너가 연결돼 있다.
	for _, name := range []string{"dns_default", "cloud_default"} {
		err := e.run("network-remove", name, nil, false)
		var ae *addons.ActionError
		if !errors.As(err, &ae) || ae.Status != http.StatusConflict || ae.Code != api.ErrComposeRejected || ae.Detail != "" {
			t.Errorf("%s: %v", name, err)
		}
	}
	if n := len(e.calls("doDockerNetworkCmd")); n != 0 {
		t.Errorf("doDockerNetworkCmd called %d times", n)
	}
	// 끊은 연결은 컨테이너 목록에서도 빠지므로 그 뒤에는 지운다. 끊기는 지금 연결돼 있는지를 getNetworks로 보므로
	// containers 키가 있는 응답으로 한다.
	e.rpc.after = nil
	if err := e.run("network-disconnect", "dns_default", api.ComposeNetworkConnectInput{Container: "dns-dns-1"}, false); err != nil {
		t.Fatal(err)
	}
	e.rpc.after = withoutNetworkMembers(t)
	for _, name := range []string{"dns_default", "media_net"} {
		if err := e.run("network-remove", name, nil, false); err != nil {
			t.Errorf("%s: %v", name, err)
		}
		if _, ok := e.network(name); ok {
			t.Errorf("%s survived", name)
		}
	}
}

func TestNetworkConnect(t *testing.T) {
	e := newNetworkTestEnv(t)
	connect := func(network, container, ip string) error {
		return e.run("network-connect", network, api.ComposeNetworkConnectInput{Container: container, IPAddress: ip}, false)
	}
	disconnect := func(network, container string) error {
		return e.run("network-disconnect", network, api.ComposeNetworkConnectInput{Container: container}, false)
	}
	mark := len(e.fake.Calls())
	if err := connect("media_net", "db", "10.91.1.50"); err != nil {
		t.Fatal(err)
	}
	checkListOrder(t, e.methodsSince(mark), "doNetworkConnect")
	n, _ := e.network("media_net")
	if len(n.Members) != 1 || n.Members[0].Name != "db" || n.Members[0].IPAddress != "10.91.1.50" {
		t.Errorf("media_net = %+v", n)
	}
	if p := e.calls("doNetworkConnect"); len(p) != 1 || p[0] != `{"command":"connect","container":"db","ipaddress":"10.91.1.50","name":"media_net"}` {
		t.Errorf("params = %v", p)
	}
	if e.invalidated == 0 {
		t.Error("connect did not clear the caches")
	}

	// 형식이 틀리거나 목록에 없는 이름, 서브넷 밖·IPv4가 아닌 IP는 OMV에 보내기 전에 거절한다.
	bad := []struct{ network, container, ip string }{
		{"media_net;id", "web", ""}, {"no-such-net", "web", ""}, {"host", "web", ""}, {"none", "web", ""},
		{"media_net", "web;id", ""}, {"media_net", "web $(id)", ""}, {"media_net", "-f", ""}, {"media_net", "ghost", ""},
		{"media_net", "db", ""}, // 이미 연결됨
		{"media_net", "web", "192.0.2.10"}, {"media_net", "web", "10.91.1.51;id"}, {"media_net", "web", "fe80::1%x;id"},
		{"media_net", "web", "::ffff:10.91.1.51"}, {"media_net", "web", "10.91.1.51/24"}, {"host", "web", "10.91.1.51"},
	}
	for _, b := range bad {
		if err := connect(b.network, b.container, b.ip); !errors.Is(err, addons.ErrInvalidTarget) {
			t.Errorf("connect %v: %v", b, err)
		}
	}
	if err := e.run("network-disconnect", "media_net", api.ComposeNetworkConnectInput{Container: "db", IPAddress: "10.91.1.50"}, false); !errors.Is(err, addons.ErrInvalidTarget) {
		t.Errorf("disconnect with ip: %v", err)
	}
	if err := disconnect("media_net", "web"); !errors.Is(err, addons.ErrInvalidTarget) {
		t.Errorf("disconnect not member: %v", err)
	}
	if n := len(e.calls("doNetworkConnect")); n != 1 {
		t.Errorf("doNetworkConnect called %d times", n)
	}

	// docker가 거절하면 docker 출력을 상세로 보인다(기본 bridge에는 고정 IP를 줄 수 없다).
	err := connect("bridge", "cloud-db-1", "10.88.0.50")
	if networkActionCode(err) != api.ErrComposeRejected || !strings.Contains(networkActionDetail(err), "user specified IP address is supported only") {
		t.Errorf("rejected: %v %q", err, networkActionDetail(err))
	}
	e.fake.SetNetworkSilent(true)
	err = connect("bridge", "cloud-db-1", "10.88.0.50")
	if networkActionCode(err) != api.ErrComposeRejected || !strings.Contains(networkActionDetail(err), "user specified IP address is supported only") {
		t.Errorf("silent: %v %q", err, networkActionDetail(err))
	}
	e.fake.SetNetworkSilent(false)

	if err := disconnect("media_net", "db"); err != nil {
		t.Fatal(err)
	}
	if n, _ := e.network("media_net"); len(n.Members) != 0 {
		t.Errorf("media_net after disconnect = %+v", n)
	}
	// 컨테이너가 원래 붙어 있던 네트워크(기본 bridge)에서도 끊는다.
	if err := disconnect("bridge", "init"); err != nil {
		t.Fatal(err)
	}
	if n, _ := e.network("bridge"); networkHasMember(n, "init") {
		t.Error("init is still on bridge")
	}
	if err := e.run("network-connect", "bridge", api.ComposeNetworkConnectInput{Container: "init"}, true); !errors.Is(err, errJobBusy) {
		t.Errorf("busy: %v", err)
	}
}

func TestNetworkInspectAndPrune(t *testing.T) {
	e := newNetworkTestEnv(t)
	out, err := e.query("network-inspect", "lan")
	if err != nil {
		t.Fatal(err)
	}
	d := out.(api.ComposeNetworkDetail)
	if !d.Parsed || d.Driver != "macvlan" || !d.IPv6 || len(d.IPAM) != 2 || len(d.Endpoints) != 1 || d.Endpoints[0].Name != "web" ||
		!slices.Contains(d.Options, api.ComposeKeyValue{Name: "parent", Value: "eth0"}) {
		t.Errorf("lan = %+v", d)
	}
	for _, name := range []string{"lan;id", "no-such-net"} {
		if _, err := e.query("network-inspect", name); !errors.Is(err, addons.ErrInvalidTarget) {
			t.Errorf("%q: %v", name, err)
		}
	}
	// 작업 중에도 상세 정보는 볼 수 있다.
	if _, err := e.impl.Actions["network-inspect"].Query(context.Background(), addons.ActionRequest{Target: "bridge", RPC: e.rpc, Jobs: networkTestJobs{true}}); err != nil {
		t.Errorf("busy inspect: %v", err)
	}

	if err := e.run("network-prune", pruneUnusedTarget, nil, true); !errors.Is(err, errJobBusy) {
		t.Errorf("busy: %v", err)
	}
	// 정리는 대상 unused만 받는다(빈 대상을 쓰는 다른 조작과 잠금을 함께 쓰지 않게).
	for _, target := range []string{"", "lan", "Unused", "unused "} {
		if err := e.run("network-prune", target, nil, false); !errors.Is(err, addons.ErrInvalidTarget) {
			t.Errorf("target %q: %v", target, err)
		}
	}
	if n := len(e.calls("doPrune")); n != 0 {
		t.Errorf("doPrune called %d times", n)
	}
	out, err = e.query("network-prune", pruneUnusedTarget)
	if err != nil {
		t.Fatal(err)
	}
	if o := out.(api.ComposeOutput); !o.OK || !strings.Contains(o.Output, "Deleted Networks:\n") || !strings.Contains(o.Output, "media_net") {
		t.Errorf("prune = %+v", o)
	}
	if p := e.calls("doPrune"); len(p) != 1 || p[0] != `{"command":"network prune"}` {
		t.Errorf("params = %v", p)
	}
	// 실행 중인 컨테이너가 없는 네트워크(정지된 컨테이너만 연결된 dns_default 포함)가 사라지고 기본 네트워크는 남는다.
	res := e.list()
	for _, name := range []string{"media_net", "iot_vlan", "dns_default"} {
		if _, ok := findNetworkByName(res.Networks, name); ok {
			t.Errorf("%s survived prune", name)
		}
	}
	for _, name := range []string{"bridge", "host", "none", "lan", "cloud_default"} {
		if _, ok := findNetworkByName(res.Networks, name); !ok {
			t.Errorf("%s was pruned", name)
		}
	}
}

// 관리자가 아니면 OMV가 거절한다(서버는 조작을 관리자에게만 열지만 OMV도 막는다).
func TestNetworkViewNeedsAdmin(t *testing.T) {
	e := newNetworkTestEnv(t)
	lr, err := e.rpc.c.Login(context.Background(), "user", "user", "")
	if err != nil {
		t.Fatal(err)
	}
	_, err = readNetworkView(context.Background(), networkTestCaller{c: e.rpc.c, sid: lr.SessionID})
	if omv.HTTPStatus(err) != http.StatusForbidden {
		t.Errorf("user: %v", err)
	}
}

// docker가 정리를 하지 않으면(OMV가 출력 읽기에서 ExecException을 던짐) docker 출력만 상세로 보이고, 캐시는 비운다.
func TestNetworkPruneRejected(t *testing.T) {
	e := newNetworkTestEnv(t)
	const fail = "Failed to execute command 'export PATH=/bin:/usr/bin; export LANG=C.UTF-8; docker network prune --force 2>&1': " +
		"Error response from daemon: a prune operation is already running"
	e.rpc.after = func(service, method string, res json.RawMessage) json.RawMessage {
		if service != "Compose" || method != "doPrune" {
			return res
		}
		b, _ := json.Marshal(e.fake.StartBg(fail))
		return b
	}
	clears := len(e.calls("clearCacheFiles"))
	_, err := e.query("network-prune", pruneUnusedTarget)
	var ae *addons.ActionError
	if !errors.As(err, &ae) || ae.Status != http.StatusUnprocessableEntity || ae.Code != api.ErrComposeRejected {
		t.Fatalf("err = %v", err)
	}
	if ae.Detail != "Error response from daemon: a prune operation is already running" || strings.Contains(err.Error(), "prune operation") {
		t.Errorf("detail = %q, err = %v", ae.Detail, err)
	}
	if _, ok := e.network("media_net"); !ok {
		t.Error("media_net was pruned")
	}
	if len(e.calls("clearCacheFiles")) <= clears || e.invalidated == 0 {
		t.Error("prune did not clear the caches")
	}
}
