package omvfake

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/netip"
	"slices"
	"strings"
)

// 네트워크 보기 RPC(engined/rpc/compose.inc, openmediavault-compose 8.2.7). 모두 관리자 전용이다.
//
//   - Compose.getNetworks (파라미터 검사 없음, applyFilter의 start·limit·sortfield·sortdir·search): {total, data}. 행마다
//     name·driver·subnet·gateway(여럿이면 "<br>"로 이음)·parent·mode·containers("이름 (IP)" 또는 이름). containers는
//     docker container ls --all의 Networks(정지된 컨테이너 포함)와 inspect의 Containers(실행 중, IP)를 합친다
//   - Compose.enumerateNetworkList: {total, data}. Network.enumerateDevices의 장치 이름(lo 제외, 이름 순서)
//   - Compose.setNetwork: 실제 OMV처럼 docker network create를 동기로 흉내 내고 출력 줄 배열을 돌려준다. 실패하면
//     ExecException 문구("Failed to execute command '…' with exit code '1': <출력>")로 예외를 던진다. SetNetworkSilent를
//     켜면 실패해도 예외 없이 출력만 돌려준다(종료 코드를 보지 않는 플러그인 흉내)
//   - Compose.doNetworkConnect {command, name, container, ipaddress}: docker network connect·disconnect. setNetwork와
//     같은 방식으로 실패를 알린다. 연결은 가짜 네트워크 상태에 남고, getContainerList의 network 칸도 docker처럼 그 연결을
//     따른다(containerNetworks)
//   - Compose.doDockerNetworkCmd {command, name}: rm·inspect를 흉내 낸 백그라운드 작업. 실패하면 작업이 실패하고,
//     Exec.isRunning이 종료 코드가 없는 ExecException 문구("Failed to execute command '…': <출력>")로 예외를 던진다
//     (compose.inc는 execBgProc 안에서 종료 코드 없이 던진다)
//   - Compose.doPrune의 network prune: 실행 중인 컨테이너가 없는 네트워크(기본 네트워크 제외)를 지운다(docker처럼
//     정지된 컨테이너만 연결된 네트워크도 지운다)
//
// 네트워크는 기본 네트워크(bridge, host, none), State가 있는 compose 프로젝트마다 "<프로젝트>_default", 컨테이너의
// Networks에 나오는 이름(backend 등)과 만든 네트워크다. 주소는 합성 값(10.x, 192.0.2.0/24, 198.51.100.0/24,
// 2001:db8::/32)이다.

// fakeNetworks는 컨테이너 관리자 네트워크 보기의 가짜 상태다. Server.networks에 둔다. s.mu를 쥔 채로 읽고 쓴다.
type fakeNetworks struct {
	// made는 만든(기본·파생이 아닌) 네트워크다.
	made []fakeNetwork
	// gone은 지운 파생 네트워크(프로젝트 기본 네트워크, 컨테이너가 쓰던 이름)다.
	gone map[string]bool
	// links는 네트워크 → connect로 더한 컨테이너(→ 고정 IP, 없으면 빈 문자열)다.
	links map[string]map[string]string
	// cut은 네트워크 → disconnect로 끊은 컨테이너다(컨테이너의 Networks에 있던 연결).
	cut map[string]map[string]bool
	// silent면 setNetwork·doNetworkConnect가 실패해도 예외 없이 출력만 돌려준다.
	silent bool
}

// fakeNetwork는 네트워크 하나다.
type fakeNetwork struct {
	Name, Driver      string
	Subnets, Gateways []string
	IPRange           string
	Parent, Mode      string
	Internal, IPv6    bool
	Aux               map[string]string
	Labels            map[string]string
	builtin           bool
}

// networkInterfaces는 Network.enumerateDevices의 합성 장치 이름이다(lo 제외).
var networkInterfaces = []string{"eth0", "eth0.20", "eth1"}

// initNetworks는 New가 부르는 네트워크 보기의 기본 상태다.
func (s *Server) initNetworks() {
	s.networks = fakeNetworks{
		made: []fakeNetwork{
			{Name: "lan", Driver: "macvlan", Parent: "eth0", Mode: "bridge", IPv6: true,
				Subnets: []string{"192.0.2.0/24", "2001:db8:10::/64"}, Gateways: []string{"192.0.2.1", "2001:db8:10::1"}},
			{Name: "iot_vlan", Driver: "ipvlan", Parent: "eth0.20", Mode: "l2",
				Subnets: []string{"198.51.100.0/24"}, Gateways: []string{"198.51.100.1"}},
			{Name: "media_net", Driver: "bridge", Subnets: []string{"10.91.1.0/24"}, Gateways: []string{"10.91.1.1"},
				Labels: map[string]string{"example.purpose": "media"}},
		},
		links: map[string]map[string]string{"lan": {"web": "192.0.2.80"}},
	}
}

// SetNetworkSilent는 setNetwork·doNetworkConnect가 실패를 예외 대신 출력으로만 알리게 한다(종료 코드를 보지 않는
// 플러그인 흉내).
func (s *Server) SetNetworkSilent(silent bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.networks.silent = silent
}

// builtinNetworks는 Docker가 늘 두는 네트워크다.
var builtinNetworks = []fakeNetwork{
	{Name: "bridge", Driver: "bridge", Subnets: []string{"10.88.0.0/16"}, Gateways: []string{"10.88.0.1"}, builtin: true},
	{Name: "host", Driver: "host", builtin: true},
	{Name: "none", Driver: "null", builtin: true},
}

// networksNow는 지금 있는 네트워크다(이름 순서가 아니다). s.mu를 쥔 채로 부른다.
func (s *Server) networksNow() []fakeNetwork {
	out := slices.Clone(builtinNetworks)
	has := func(name string) bool {
		return slices.ContainsFunc(out, func(n fakeNetwork) bool { return n.Name == name })
	}
	for i, f := range s.compose.Files {
		name := f.Name + "_default"
		if f.State == "" || s.networks.gone[name] || has(name) {
			continue
		}
		subnet := fmt.Sprintf("10.90.%d.0/24", i+1)
		out = append(out, fakeNetwork{
			Name: name, Driver: "bridge", Subnets: []string{subnet}, Gateways: []string{fmt.Sprintf("10.90.%d.1", i+1)},
			Labels: map[string]string{"com.docker.compose.network": "default", "com.docker.compose.project": f.Name},
		})
	}
	for _, c := range s.containersNow() {
		for _, n := range strings.Split(c.Networks, ",") {
			if n = strings.TrimSpace(n); n == "" || has(n) || s.networks.gone[n] {
				continue
			}
			// 서브넷은 이름에서 정해 다른 네트워크가 생기고 지워져도 바뀌지 않게 한다.
			k := int(sha256.Sum256([]byte("fake-subnet:" + n))[0])%200 + 10
			out = append(out, fakeNetwork{
				Name: n, Driver: "bridge", Subnets: []string{fmt.Sprintf("10.89.%d.0/24", k)}, Gateways: []string{fmt.Sprintf("10.89.%d.1", k)},
			})
		}
	}
	for _, n := range s.networks.made {
		if !has(n.Name) {
			out = append(out, n)
		}
	}
	return out
}

// findNetwork는 이름이 name인 네트워크다. s.mu를 쥔 채로 부른다.
func (s *Server) findNetwork(name string) (fakeNetwork, bool) {
	list := s.networksNow()
	i := slices.IndexFunc(list, func(n fakeNetwork) bool { return n.Name == name })
	if i < 0 {
		return fakeNetwork{}, false
	}
	return list[i], true
}

// fakeNetworkMember는 네트워크에 연결된 컨테이너 하나다. IP는 실행 중일 때만 있다.
type fakeNetworkMember struct {
	Name, IP string
	Running  bool
}

// containerNetworks는 getContainerList의 network 칸이다(docker container ls의 Networks처럼 쉼표로 잇는다). 컨테이너의
// Networks에서 disconnect로 끊은 것을 빼고 connect로 더한 것을 이름 순서로 붙인다(networkMembers와 같은 규칙).
// s.mu를 쥔 채로 부른다.
func (s *Server) containerNetworks(c fakeContainer) string {
	var out []string
	for _, n := range strings.Split(c.Networks, ",") {
		if n = strings.TrimSpace(n); n != "" && !s.networks.cut[n][c.Name] && !slices.Contains(out, n) {
			out = append(out, n)
		}
	}
	var linked []string
	for n, members := range s.networks.links {
		if _, ok := members[c.Name]; ok && !slices.Contains(out, n) {
			linked = append(linked, n)
		}
	}
	slices.Sort(linked)
	return strings.Join(append(out, linked...), ",")
}

// networkMembers는 네트워크 n에 연결된 컨테이너다(이름 순서). s.mu를 쥔 채로 부른다.
func (s *Server) networkMembers(n fakeNetwork) []fakeNetworkMember {
	var out []fakeNetworkMember
	static := s.networks.links[n.Name]
	for _, c := range s.containersNow() {
		_, linked := static[c.Name]
		configured := slices.ContainsFunc(strings.Split(c.Networks, ","), func(x string) bool { return strings.TrimSpace(x) == n.Name })
		if !linked && (!configured || s.networks.cut[n.Name][c.Name]) {
			continue
		}
		st := stateOf(c.Status)
		out = append(out, fakeNetworkMember{Name: c.Name, Running: st == "running" || st == "paused" || st == "restarting", IP: static[c.Name]})
	}
	slices.SortFunc(out, func(a, b fakeNetworkMember) int { return strings.Compare(a.Name, b.Name) })
	// 고정 IP가 없는 실행 중인 컨테이너는 서브넷의 앞쪽 주소를 차례로 받는다.
	var base netip.Addr
	if len(n.Subnets) > 0 {
		if p, err := netip.ParsePrefix(n.Subnets[0]); err == nil && p.Addr().Is4() {
			base = p.Masked().Addr().Next()
		}
	}
	next := base
	for i := range out {
		if !out[i].Running {
			out[i].IP = ""
			continue
		}
		if out[i].IP != "" || !base.IsValid() {
			continue
		}
		next = next.Next()
		out[i].IP = next.String()
	}
	return out
}

// handleNetworks는 compose 플러그인의 네트워크 RPC를 처리한다. 모르는 메서드면 ok가 false다. s.mu를 쥔 채로 부른다.
func (s *Server) handleNetworks(sess *session, method string, params json.RawMessage) (any, *rpcError, bool) {
	switch method {
	case "getNetworks", "enumerateNetworkList", "setNetwork", "doNetworkConnect", "doDockerNetworkCmd":
	default:
		return nil, nil, false
	}
	if !sess.admin {
		return nil, errStatus(http.StatusForbidden, "Invalid context role."), true
	}
	switch method {
	case "getNetworks":
		list := s.networksNow()
		data := make([]map[string]any, 0, len(list))
		for _, n := range list {
			containers := []string{}
			for _, m := range s.networkMembers(n) {
				if m.IP != "" {
					containers = append(containers, fmt.Sprintf("%s (%s)", m.Name, m.IP))
				} else {
					containers = append(containers, m.Name)
				}
			}
			data = append(data, map[string]any{
				"name": n.Name, "driver": n.Driver, "subnet": strings.Join(n.Subnets, "<br>"), "gateway": strings.Join(n.Gateways, "<br>"),
				"parent": n.Parent, "mode": n.Mode, "containers": containers,
			})
		}
		return map[string]any{"total": len(data), "data": data}, nil, true
	case "enumerateNetworkList":
		return map[string]any{"total": len(networkInterfaces), "data": networkInterfaces}, nil, true
	case "setNetwork":
		res, e := s.createNetwork(params)
		return res, e, true
	case "doNetworkConnect":
		res, e := s.connectNetwork(params)
		return res, e, true
	case "doDockerNetworkCmd":
		return s.networkCommand(params), nil, true
	}
	return nil, nil, false
}

// networkExecFailed는 OMV ExecException의 문구다(Process::execute가 0이 아닌 종료 코드로 던진다).
func networkExecFailed(cmdLine, output string) string {
	return fmt.Sprintf("Failed to execute command 'export LC_ALL=C.UTF-8; %s 2>&1' with exit code '1': %s", cmdLine, output)
}

// networkBgExecFailed는 백그라운드 docker 명령(doDockerNetworkCmd)이 실패했을 때의 ExecException 문구다. compose.inc는
// execBgProc 안에서 명령 줄과 출력만으로 던지므로 종료 코드가 없다.
func networkBgExecFailed(cmdLine, output string) string {
	return fmt.Sprintf("Failed to execute command 'export LC_ALL=C.UTF-8; export LANGUAGE=; %s 2>&1': %s", cmdLine, output)
}

// networkSyncResult는 동기 docker 명령(setNetwork, doNetworkConnect)의 결과다. 실패면 예외를 던지고, silent면 출력만 준다.
func (s *Server) networkSyncResult(cmdLine, failure string, output []string) (any, *rpcError) {
	if failure == "" {
		return output, nil
	}
	if s.networks.silent {
		return []string{failure}, nil
	}
	return nil, errStatus(http.StatusInternalServerError, networkExecFailed(cmdLine, failure))
}

// networkCreateParams는 setNetwork가 읽는 파라미터다(검사 없이 읽는다).
type networkCreateParams struct {
	Name          string `json:"name"`
	Driver        string `json:"driver"`
	Internal      bool   `json:"internal"`
	ParentNetwork string `json:"parentnetwork"`
	MacvlanMode   string `json:"macvlanmode"`
	IpvlanMode    string `json:"ipvlanmode"`
	IPv6          bool   `json:"ipv6"`
	Subnet        string `json:"subnet"`
	Gateway       string `json:"gateway"`
	Subnet6       string `json:"subnet6"`
	Gateway6      string `json:"gateway6"`
	IPRange       string `json:"iprange"`
	AuxAddress    string `json:"auxaddress"`
}

// createNetwork는 setNetwork(docker network create)를 흉내 낸다. s.mu를 쥔 채로 부른다.
func (s *Server) createNetwork(params json.RawMessage) (any, *rpcError) {
	var p networkCreateParams
	if json.Unmarshal(params, &p) != nil {
		return nil, errStatus(http.StatusInternalServerError, "Invalid RPC parameters.")
	}
	cmd := "docker network create --driver '" + p.Driver + "' '" + p.Name + "'"
	fail := func(msg string) (any, *rpcError) {
		return s.networkSyncResult(cmd, "Error response from daemon: "+msg, nil)
	}
	if _, ok := s.findNetwork(p.Name); ok {
		return fail("network with name " + p.Name + " already exists")
	}
	if !slices.Contains([]string{"bridge", "macvlan", "ipvlan", "overlay"}, p.Driver) {
		return fail(`plugin "` + p.Driver + `" not found`)
	}
	if p.Driver == "overlay" {
		return fail("This node is not a swarm manager. Use \"docker swarm init\" or \"docker swarm join\" to connect this node to swarm and try again.")
	}
	n := fakeNetwork{Name: p.Name, Driver: p.Driver, Internal: p.Internal && p.Driver == "bridge", IPv6: p.IPv6, Aux: map[string]string{}}
	if p.Driver != "bridge" {
		n.Parent = p.ParentNetwork
		parent, _, _ := strings.Cut(n.Parent, ".")
		if n.Parent != "" && !slices.Contains(networkInterfaces, parent) {
			return fail("-o parent interface was not found on the host: " + n.Parent)
		}
		n.Mode = map[string]string{"macvlan": p.MacvlanMode, "ipvlan": p.IpvlanMode}[p.Driver]
	}
	taken := func(q netip.Prefix) bool {
		for _, other := range s.networksNow() {
			for _, sub := range other.Subnets {
				if o, err := netip.ParsePrefix(sub); err == nil && o.Overlaps(q) {
					return true
				}
			}
		}
		return false
	}
	if p.Subnet != "" {
		q, err := netip.ParsePrefix(p.Subnet)
		if err != nil {
			return fail("invalid CIDR address: " + p.Subnet)
		}
		if taken(q) {
			return fail("invalid pool request: Pool overlaps with other one on this address space")
		}
		n.Subnets = append(n.Subnets, q.String())
		gw := p.Gateway
		if gw == "" {
			gw = q.Masked().Addr().Next().String()
		}
		n.Gateways = append(n.Gateways, gw)
		n.IPRange = p.IPRange
	} else {
		for k := 2; k < 250; k++ {
			q := netip.MustParsePrefix(fmt.Sprintf("10.91.%d.0/24", k))
			if !taken(q) {
				n.Subnets, n.Gateways = []string{q.String()}, []string{q.Addr().Next().String()}
				break
			}
		}
	}
	if p.Subnet6 != "" {
		if !p.IPv6 {
			return fail("cannot use an IPv6 subnet without enabling IPv6")
		}
		n.Subnets = append(n.Subnets, p.Subnet6)
		if p.Gateway6 != "" {
			n.Gateways = append(n.Gateways, p.Gateway6)
		}
	}
	for _, entry := range strings.Split(p.AuxAddress, ",") {
		if name, ip, ok := strings.Cut(strings.TrimSpace(entry), "="); ok {
			n.Aux[name] = ip
		}
	}
	s.networks.made = append(slices.Clone(s.networks.made), n)
	delete(s.networks.gone, n.Name)
	return s.networkSyncResult(cmd, "", []string{networkID(n.Name)})
}

// networkConnectParams는 doNetworkConnect가 읽는 파라미터다.
type networkConnectParams struct {
	Command   string `json:"command"`
	Name      string `json:"name"`
	Container string `json:"container"`
	IPAddress string `json:"ipaddress"`
}

// connectNetwork는 doNetworkConnect(docker network connect·disconnect)를 흉내 낸다. s.mu를 쥔 채로 부른다.
func (s *Server) connectNetwork(params json.RawMessage) (any, *rpcError) {
	var p networkConnectParams
	if json.Unmarshal(params, &p) != nil {
		return nil, errStatus(http.StatusInternalServerError, "Invalid RPC parameters.")
	}
	command := "connect"
	if p.Command == "disconnect" {
		command = "disconnect"
	}
	cmd := "docker network " + command + " " + p.Name + " " + p.Container
	fail := func(msg string) (any, *rpcError) {
		return s.networkSyncResult(cmd, "Error response from daemon: "+msg, nil)
	}
	n, ok := s.findNetwork(p.Name)
	if !ok {
		return fail("network " + p.Name + " not found")
	}
	if _, ok := s.findContainer(p.Container); !ok {
		return fail("No such container: " + p.Container)
	}
	if n.Name == "host" || n.Name == "none" {
		return fail("container cannot be disconnected from host network or connected to host network")
	}
	member := slices.ContainsFunc(s.networkMembers(n), func(m fakeNetworkMember) bool { return m.Name == p.Container })
	if command == "disconnect" {
		if !member {
			return fail("container " + p.Container + " is not connected to network " + p.Name)
		}
		s.setNetworkLink(n.Name, p.Container, false, "")
		return s.networkSyncResult(cmd, "", []string{})
	}
	if member {
		return fail("endpoint with name " + p.Container + " already exists in network " + p.Name)
	}
	if p.IPAddress != "" {
		if n.builtin {
			return fail("user specified IP address is supported only when connecting to networks with user configured subnets")
		}
		addr, err := netip.ParseAddr(p.IPAddress)
		in := false
		for _, sub := range n.Subnets {
			if q, perr := netip.ParsePrefix(sub); perr == nil && err == nil && q.Contains(addr) {
				in = true
			}
		}
		if !in {
			return fail("invalid endpoint settings:\nno configured subnet or ip-range contain the IP address " + p.IPAddress)
		}
	}
	s.setNetworkLink(n.Name, p.Container, true, p.IPAddress)
	return s.networkSyncResult(cmd, "", []string{})
}

// setNetworkLink는 컨테이너 하나의 연결을 바꾼다. 넘겨받은 맵을 바꾸지 않게 복사한다. s.mu를 쥔 채로 부른다.
func (s *Server) setNetworkLink(network, container string, connect bool, ip string) {
	links := map[string]map[string]string{}
	for k, v := range s.networks.links {
		links[k] = v
	}
	cut := map[string]map[string]bool{}
	for k, v := range s.networks.cut {
		cut[k] = v
	}
	l := map[string]string{}
	for k, v := range links[network] {
		l[k] = v
	}
	c := map[string]bool{}
	for k, v := range cut[network] {
		c[k] = v
	}
	if connect {
		l[container] = ip
		delete(c, container)
	} else {
		delete(l, container)
		c[container] = true
	}
	links[network], cut[network] = l, c
	s.networks.links, s.networks.cut = links, cut
}

// removeNetwork는 네트워크 하나를 지운다. s.mu를 쥔 채로 부른다.
func (s *Server) removeNetwork(name string) {
	s.networks.made = slices.DeleteFunc(slices.Clone(s.networks.made), func(n fakeNetwork) bool { return n.Name == name })
	gone := map[string]bool{name: true}
	for k, v := range s.networks.gone {
		gone[k] = v
	}
	s.networks.gone = gone
	links := map[string]map[string]string{}
	for k, v := range s.networks.links {
		if k != name {
			links[k] = v
		}
	}
	s.networks.links = links
}

// networkCommand는 doDockerNetworkCmd의 백그라운드 작업을 등록한다. 실제 OMV처럼 파라미터를 검사하지 않는다.
// s.mu를 쥔 채로 부른다.
func (s *Server) networkCommand(params json.RawMessage) string {
	var p struct {
		Command string `json:"command"`
		Name    string `json:"name"`
	}
	json.Unmarshal(params, &p)
	cmd := "docker network " + p.Command + " " + p.Name
	fail := func(msg string) string {
		return s.startBg(networkBgExecFailed(cmd, "Error response from daemon: "+msg), nil)
	}
	n, ok := s.findNetwork(p.Name)
	if !ok {
		return fail("network " + p.Name + " not found")
	}
	switch p.Command {
	case "rm":
		if n.builtin {
			return fail(n.Name + " is a pre-defined network and cannot be removed")
		}
		if slices.ContainsFunc(s.networkMembers(n), func(m fakeNetworkMember) bool { return m.Running }) {
			return fail("error while removing network: network " + n.Name + " id " + networkID(n.Name) + " has active endpoints")
		}
		return s.startJob(&bgJob{chunks: []string{n.Name + "\n"}, polls: s.bgPolls, onDone: func() { s.removeNetwork(n.Name) }})
	case "inspect":
		return s.startJob(&bgJob{chunks: []string{s.networkInspect(n)}, polls: s.bgPolls})
	}
	return fail("unknown command")
}

// networkID는 이름에서 만든 64자리 가짜 네트워크 id다.
func networkID(name string) string {
	h := sha256.Sum256([]byte("fake-network:" + name))
	return hex.EncodeToString(h[:])
}

// networkInspect는 docker network inspect의 합성 출력이다(항목 하나의 JSON 배열, 실제처럼 들여 쓴다).
func (s *Server) networkInspect(n fakeNetwork) string {
	config := []map[string]any{}
	for i, sub := range n.Subnets {
		c := map[string]any{"Subnet": sub}
		if i < len(n.Gateways) {
			c["Gateway"] = n.Gateways[i]
		}
		if i == 0 && n.IPRange != "" {
			c["IPRange"] = n.IPRange
		}
		if i == 0 && len(n.Aux) > 0 {
			c["AuxiliaryAddresses"] = n.Aux
		}
		config = append(config, c)
	}
	containers := map[string]any{}
	for i, m := range s.networkMembers(n) {
		if !m.Running {
			continue
		}
		bits := 24
		if len(n.Subnets) > 0 {
			if q, err := netip.ParsePrefix(n.Subnets[0]); err == nil {
				bits = q.Bits()
			}
		}
		ep := map[string]any{
			"Name": m.Name, "EndpointID": networkID("endpoint:" + n.Name + ":" + m.Name),
			"MacAddress": fmt.Sprintf("02:42:0a:00:00:%02x", i+2), "IPv4Address": "", "IPv6Address": "",
		}
		if m.IP != "" {
			ep["IPv4Address"] = fmt.Sprintf("%s/%d", m.IP, bits)
		}
		containers[containerID(m.Name)] = ep
	}
	options := map[string]string{}
	if n.Parent != "" {
		options["parent"] = n.Parent
	}
	if n.Mode != "" {
		options[n.Driver+"_mode"] = n.Mode
	}
	if n.Name == "bridge" {
		options["com.docker.network.bridge.default_bridge"] = "true"
		options["com.docker.network.bridge.name"] = "docker0"
	}
	labels := n.Labels
	if labels == nil {
		labels = map[string]string{}
	}
	scope := "local"
	doc := map[string]any{
		"Name": n.Name, "Id": networkID(n.Name), "Created": "2026-11-26T09:00:00.123456789Z", "Scope": scope, "Driver": n.Driver,
		"EnableIPv4": true, "EnableIPv6": n.IPv6,
		"IPAM":     map[string]any{"Driver": "default", "Options": map[string]string{}, "Config": config},
		"Internal": n.Internal, "Attachable": false, "Ingress": false, "ConfigFrom": map[string]string{"Network": ""}, "ConfigOnly": false,
		"Containers": containers, "Options": options, "Labels": labels,
	}
	b, _ := json.MarshalIndent([]any{doc}, "", "    ")
	return string(b) + "\n"
}

// pruneNetworks는 Compose.doPrune의 네트워크 명령(network prune)을 처리한다. 처리했으면 백그라운드 작업과 true를 돌려준다.
// containers.go의 prune이 부른다. s.mu를 쥔 채로 부른다.
func (s *Server) pruneNetworks(command string) (*bgJob, bool) {
	if command != "network prune" {
		return nil, false
	}
	var gone []string
	for _, n := range s.networksNow() {
		if n.builtin || slices.ContainsFunc(s.networkMembers(n), func(m fakeNetworkMember) bool { return m.Running }) {
			continue
		}
		gone = append(gone, n.Name)
	}
	slices.Sort(gone)
	chunks := []string{}
	if len(gone) > 0 {
		chunks = append(chunks, "Deleted Networks:\n")
		for _, name := range gone {
			chunks = append(chunks, name+"\n")
		}
	}
	return &bgJob{chunks: chunks, polls: s.bgPolls, onDone: func() {
		for _, name := range gone {
			s.removeNetwork(name)
		}
	}}, true
}
