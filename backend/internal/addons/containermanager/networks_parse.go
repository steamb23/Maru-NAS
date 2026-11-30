package containermanager

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/netip"
	"regexp"
	"slices"
	"strings"

	"maru/backend/internal/api"
)

// 네트워크 보기의 OMV 응답 읽기: Compose.getNetworks, Compose.enumerateNetworkList, docker network inspect 출력.

// builtinNetworkNames는 Docker가 늘 두는 기본 네트워크다. 지우지 않는다.
var builtinNetworkNames = []string{"bridge", "host", "none"}

// networkRow는 Compose.getNetworks의 data 한 행이다(compose.inc 8.2.7). subnet·gateway는 IPAM 설정마다 "<br>"로 이었고,
// containers는 "이름 (IP)" 또는 이름이다(IP는 실행 중인 컨테이너만).
type networkRow struct {
	Name       string      `json:"name"`
	Driver     string      `json:"driver"`
	Subnet     string      `json:"subnet"`
	Gateway    string      `json:"gateway"`
	Parent     string      `json:"parent"`
	Mode       string      `json:"mode"`
	Containers flexStrings `json:"containers"`
}

// networkBreak는 getNetworks가 여러 값을 잇는 줄 바꿈 태그다(<br>, 다른 판의 <br/>).
var networkBreak = regexp.MustCompile(`<br\s*/?>`)

// networkMemberPattern은 getNetworks의 연결된 컨테이너 한 항목이다("이름 (IP)" 또는 이름).
var networkMemberPattern = regexp.MustCompile(`^/?([^\s()]+)(?: \(([^()]*)\))?$`)

// splitNetworkValues는 "<br>"로 이은 값을 나눈다. 빈 조각은 버린다.
func splitNetworkValues(s string) []string {
	out := []string{}
	for _, part := range networkBreak.Split(s, -1) {
		if part = strings.TrimSpace(part); part != "" {
			out = append(out, part)
		}
	}
	return out
}

// ParseNetworkList는 Compose.getNetworks 응답({total, data})을 읽고 연결된 컨테이너에 컨테이너 목록의 상태를 붙인다.
// containers가 비면 상태는 unknown이다. 네트워크는 이름 순서, 연결된 컨테이너도 이름 순서다. 이름이 컨테이너 이름
// 형식이 아닌 항목과 IP가 주소가 아닌 값은 버린다.
func ParseNetworkList(raw json.RawMessage, containers []api.ComposeContainerInfo) (api.ComposeNetworksResponse, error) {
	var list struct {
		Data []networkRow `json:"data"`
	}
	if err := json.Unmarshal(raw, &list); err != nil {
		return api.ComposeNetworksResponse{}, fmt.Errorf("compose network list: %w", err)
	}
	states := make(map[string]string, len(containers))
	for _, c := range containers {
		states[c.Name] = c.State
	}
	res := api.ComposeNetworksResponse{
		AddonSources: api.AddonSources{Sources: []string{Source}},
		Networks:     make([]api.ComposeNetwork, 0, len(list.Data)),
		Containers:   make([]api.ComposeNetworkContainer, 0, len(containers)),
	}
	for _, r := range list.Data {
		name := strings.TrimSpace(r.Name)
		if name == "" {
			continue
		}
		nw := api.ComposeNetwork{
			Name:     name,
			Driver:   strings.TrimSpace(r.Driver),
			Subnets:  splitNetworkValues(r.Subnet),
			Gateways: splitNetworkValues(r.Gateway),
			Parent:   strings.TrimSpace(r.Parent),
			Mode:     strings.TrimSpace(r.Mode),
			Builtin:  slices.Contains(builtinNetworkNames, name),
			Members:  []api.ComposeNetworkMember{},
		}
		for _, item := range r.Containers {
			m := networkMemberPattern.FindStringSubmatch(strings.TrimSpace(item))
			if m == nil || !ValidContainerName(m[1]) || networkHasMember(nw, m[1]) {
				continue
			}
			member := api.ComposeNetworkMember{Name: m[1], State: "unknown"}
			if addr, err := netip.ParseAddr(m[2]); err == nil {
				member.IPAddress = addr.String()
			}
			if st, ok := states[member.Name]; ok && st != "" {
				member.State = st
			}
			nw.Members = append(nw.Members, member)
		}
		slices.SortFunc(nw.Members, func(a, b api.ComposeNetworkMember) int { return strings.Compare(a.Name, b.Name) })
		res.Networks = append(res.Networks, nw)
	}
	slices.SortFunc(res.Networks, func(a, b api.ComposeNetwork) int { return strings.Compare(a.Name, b.Name) })
	for _, c := range containers {
		networks := c.Networks
		if networks == nil {
			networks = []string{}
		}
		res.Containers = append(res.Containers, api.ComposeNetworkContainer{Name: c.Name, State: c.State, Networks: networks})
	}
	return res, nil
}

// networkInterfacePattern은 리눅스 네트워크 장치 이름이다(15바이트, eth0.10 같은 VLAN 포함). 공백·'/'·셸 특수 문자를
// 막는다.
var networkInterfacePattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,14}$`)

// ValidNetworkInterface는 s가 상위 인터페이스로 받는 장치 이름 형식인지다.
func ValidNetworkInterface(s string) bool { return networkInterfacePattern.MatchString(s) }

// dockerInterfacePattern은 Docker가 만드는 장치 이름이다: 컨테이너 쪽 짝(veth…), 기본 브리지(docker0), 사용자 정의
// 브리지(br-<네트워크 id 12자리>). macvlan·ipvlan의 상위로 쓸 장치가 아니다. OMV Network.enumerateDevices는 장치 종류마다
// 정한 이름 형식에 맞는 장치만 나열하므로(브리지는 br<숫자>, 가상 장치는 tun·tap·veth) 지금은 veth만 넘어온다.
// docker0·br-<id>는 OMV가 형식을 넓힐 때를 위해 함께 뺀다. 사용자가 만든 호스트 브리지(br0 등)는 상위가 될 수 있으므로 남긴다.
var dockerInterfacePattern = regexp.MustCompile(`^(veth[0-9a-f]+|docker0|br-[0-9a-f]{12})$`)

// ParseNetworkInterfaces는 Compose.enumerateNetworkList 응답({total, data})을 읽는다. data는 장치 이름 배열이지만
// PHP가 키를 다시 매기지 않으면 객체로 올 수 있다. 형식에 맞지 않는 이름과 Docker가 만든 장치(OMV는 veth를 빼지
// 않는다)는 버리고 이름 순서로 준다.
func ParseNetworkInterfaces(raw json.RawMessage) (api.ComposeNetworkInterfacesResponse, error) {
	var resp struct {
		Data json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(raw, &resp); err != nil {
		return api.ComposeNetworkInterfacesResponse{}, fmt.Errorf("compose network interfaces: %w", err)
	}
	var names []string
	if json.Unmarshal(resp.Data, &names) != nil {
		var byKey map[string]string
		if err := json.Unmarshal(resp.Data, &byKey); err != nil {
			return api.ComposeNetworkInterfacesResponse{}, fmt.Errorf("compose network interfaces: %w", err)
		}
		for _, v := range byKey {
			names = append(names, v)
		}
	}
	out := []string{}
	for _, name := range names {
		name = strings.TrimSpace(name)
		if ValidNetworkInterface(name) && !dockerInterfacePattern.MatchString(name) && !slices.Contains(out, name) {
			out = append(out, name)
		}
	}
	slices.Sort(out)
	return api.ComposeNetworkInterfacesResponse{Interfaces: out}, nil
}

// networkInspectDoc은 docker network inspect 출력의 한 항목에서 읽는 칸이다.
type networkInspectDoc struct {
	Name       string `json:"Name"`
	ID         string `json:"Id"`
	Created    string `json:"Created"`
	Scope      string `json:"Scope"`
	Driver     string `json:"Driver"`
	EnableIPv6 bool   `json:"EnableIPv6"`
	Internal   bool   `json:"Internal"`
	Attachable bool   `json:"Attachable"`
	IPAM       struct {
		Config []struct {
			Subnet             string            `json:"Subnet"`
			Gateway            string            `json:"Gateway"`
			IPRange            string            `json:"IPRange"`
			AuxiliaryAddresses map[string]string `json:"AuxiliaryAddresses"`
		} `json:"Config"`
	} `json:"IPAM"`
	Containers map[string]struct {
		Name        string `json:"Name"`
		MacAddress  string `json:"MacAddress"`
		IPv4Address string `json:"IPv4Address"`
		IPv6Address string `json:"IPv6Address"`
	} `json:"Containers"`
	Options map[string]string `json:"Options"`
	Labels  map[string]string `json:"Labels"`
}

// ParseNetworkInspect는 docker network inspect 출력(항목 하나의 JSON 배열)을 읽는다. 읽지 못하면(잘렸거나 모르는 모양)
// 원문만 준다.
func ParseNetworkInspect(text string, cut bool) api.ComposeNetworkDetail {
	res := api.ComposeNetworkDetail{
		Raw:       cleanText(strings.TrimRight(text, "\n")+"\n", 0),
		IPAM:      []api.ComposeNetworkIPAM{},
		Options:   []api.ComposeKeyValue{},
		Labels:    []api.ComposeKeyValue{},
		Endpoints: []api.ComposeNetworkEndpoint{},
	}
	if cut {
		return res
	}
	var docs []networkInspectDoc
	if err := json.Unmarshal(bytes.TrimSpace([]byte(inspectJSON(text))), &docs); err != nil || len(docs) == 0 {
		return res
	}
	d := docs[0]
	res.Parsed = true
	res.ID = d.ID
	res.Name = d.Name
	res.Driver = d.Driver
	res.Scope = d.Scope
	res.Created = inspectTime(d.Created)
	res.Internal = d.Internal
	res.Attachable = d.Attachable
	res.IPv6 = d.EnableIPv6
	for _, c := range d.IPAM.Config {
		ipam := api.ComposeNetworkIPAM{Subnet: c.Subnet, Gateway: c.Gateway, IPRange: c.IPRange, AuxAddresses: networkKeyValues(c.AuxiliaryAddresses)}
		res.IPAM = append(res.IPAM, ipam)
	}
	res.Options = networkKeyValues(d.Options)
	res.Labels = networkKeyValues(d.Labels)
	for _, c := range d.Containers {
		res.Endpoints = append(res.Endpoints, api.ComposeNetworkEndpoint{
			Name: strings.TrimPrefix(c.Name, "/"), IPv4Address: c.IPv4Address, IPv6Address: c.IPv6Address, MacAddress: c.MacAddress,
		})
	}
	slices.SortFunc(res.Endpoints, func(a, b api.ComposeNetworkEndpoint) int { return strings.Compare(a.Name, b.Name) })
	return res
}

// networkKeyValues는 맵을 이름 순서의 목록으로 바꾼다.
func networkKeyValues(m map[string]string) []api.ComposeKeyValue {
	out := make([]api.ComposeKeyValue, 0, len(m))
	for k, v := range m {
		out = append(out, api.ComposeKeyValue{Name: k, Value: v})
	}
	slices.SortFunc(out, func(a, b api.ComposeKeyValue) int { return strings.Compare(a.Name, b.Name) })
	return out
}
