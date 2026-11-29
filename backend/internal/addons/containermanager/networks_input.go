package containermanager

import (
	"errors"
	"fmt"
	"net/netip"
	"regexp"
	"slices"
	"strings"

	"maru/backend/internal/api"
)

// 새 네트워크 입력(network-create)과 연결의 고정 IP 검사. 프론트(networks.ts의 checkNetworkForm)도 같은 규칙으로 입력칸
// 아래 오류를 보이며, 백엔드는 규칙에 맞지 않으면 400으로 거절한다. 주소는 netip로 읽어 다시 쓴 값만 OMV에 보낸다.

// networkNamePattern은 docker 네트워크 이름 형식이다(컨테이너 이름과 같은 [a-zA-Z0-9][a-zA-Z0-9_.-]). '-'로 시작하는
// 값(옵션으로 읽힘), 공백·셸 특수 문자를 막는다. doDockerNetworkCmd·doNetworkConnect가 이름을 이스케이프하지 않는다.
var networkNamePattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$`)

// ValidNetworkName은 name이 docker 네트워크 이름 형식인지다.
func ValidNetworkName(name string) bool { return networkNamePattern.MatchString(name) }

// networkAuxNamePattern은 보조 주소의 이름(호스트 이름)이다.
var networkAuxNamePattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$`)

// networkModes는 드라이버마다 받는 모드다(compose 플러그인 워크벤치의 선택지와 같다).
var networkModes = map[string][]string{
	"macvlan": {"bridge", "private", "vepa", "passthru"},
	"ipvlan":  {"l2", "l3"},
}

// maxNetworkAux는 보조 주소 수의 상한이다.
const maxNetworkAux = 16

// errNetworkInput은 새 네트워크 입력이 규칙에 맞지 않는다는 뜻이다(400). 어느 칸인지는 감싼 문구에 있다(로그용).
var errNetworkInput = errors.New("invalid network input")

func badNetworkInput(field string) error { return fmt.Errorf("%w: %s", errNetworkInput, field) }

// parseNetworkIPv4는 s를 IPv4 주소로 읽는다. IPv4에 대응한 IPv6(::ffff:a.b.c.d)과 영역(%eth0)은 받지 않는다.
func parseNetworkIPv4(s string) (netip.Addr, bool) {
	a, err := netip.ParseAddr(s)
	return a, err == nil && a.Is4()
}

// parseNetworkIPv6은 s를 IPv6 주소로 읽는다. IPv4에 대응한 주소와 영역(%eth0)은 받지 않는다.
func parseNetworkIPv6(s string) (netip.Addr, bool) {
	a, err := netip.ParseAddr(s)
	return a, err == nil && a.Is6() && !a.Is4In6() && a.Zone() == ""
}

// parseNetworkSubnet은 s를 네트워크 주소로 끝나는 CIDR(10.30.0.0/24)로 읽는다. v6이면 IPv6, 아니면 IPv4여야 한다.
func parseNetworkSubnet(s string, v6 bool) (netip.Prefix, bool) {
	p, err := netip.ParsePrefix(s)
	if err != nil || p != p.Masked() {
		return netip.Prefix{}, false
	}
	if v6 {
		return p, p.Addr().Is6() && !p.Addr().Is4In6()
	}
	return p, p.Addr().Is4()
}

// NetworkCreateParams는 새 네트워크 입력을 검사하고 Compose.setNetwork 파라미터를 만든다. setNetwork는 subnet·gateway·
// iprange·auxaddress를 검사 없이 읽으므로 빈 값을 포함해 모든 키를 보낸다. 규칙:
//   - 드라이버는 bridge·macvlan·ipvlan(overlay는 Swarm이 필요해 받지 않는다). 내부 전용은 bridge만, 상위 인터페이스와
//     모드는 macvlan·ipvlan만이고 상위 인터페이스는 반드시 준다
//   - IPv4 서브넷은 네트워크 주소로 끝나는 CIDR이고, 게이트웨이·IP 범위는 서브넷이 있을 때만 그 안에 있어야 한다
//   - IPv6 서브넷·게이트웨이는 IPv6을 켰을 때만 받고 게이트웨이는 그 서브넷 안이다
//   - 보조 주소는 "이름=IP"를 쉼표로 이은 값이며 IP는 같은 종류의 서브넷 안이다
func NetworkCreateParams(name string, in api.ComposeNetworkInput) (map[string]any, error) {
	if !ValidNetworkName(name) {
		return nil, badNetworkInput("name")
	}
	params := map[string]any{
		"name": name, "driver": in.Driver, "internal": false, "parentnetwork": "", "macvlanmode": "", "ipvlanmode": "",
		"ipv6": in.IPv6, "subnet": "", "gateway": "", "subnet6": "", "gateway6": "", "iprange": "", "auxaddress": "",
	}
	switch in.Driver {
	case "bridge":
		if in.Parent != "" || in.Mode != "" {
			return nil, badNetworkInput("parent")
		}
		params["internal"] = in.Internal
	case "macvlan", "ipvlan":
		if in.Internal {
			return nil, badNetworkInput("internal")
		}
		if !ValidNetworkInterface(in.Parent) {
			return nil, badNetworkInput("parent")
		}
		if in.Mode != "" && !slices.Contains(networkModes[in.Driver], in.Mode) {
			return nil, badNetworkInput("mode")
		}
		params["parentnetwork"] = in.Parent
		params[in.Driver+"mode"] = in.Mode
	default:
		return nil, badNetworkInput("driver")
	}

	var subnet, subnet6 netip.Prefix
	if in.Subnet != "" {
		p, ok := parseNetworkSubnet(in.Subnet, false)
		if !ok {
			return nil, badNetworkInput("subnet")
		}
		subnet = p
		params["subnet"] = p.String()
	}
	if in.Gateway != "" {
		gw, ok := parseNetworkIPv4(in.Gateway)
		if !ok || !subnet.IsValid() || !subnet.Contains(gw) {
			return nil, badNetworkInput("gateway")
		}
		params["gateway"] = gw.String()
	}
	if in.IPRange != "" {
		r, ok := parseNetworkSubnet(in.IPRange, false)
		if !ok || !subnet.IsValid() || r.Bits() < subnet.Bits() || !subnet.Contains(r.Addr()) {
			return nil, badNetworkInput("ipRange")
		}
		params["iprange"] = r.String()
	}
	if !in.IPv6 && (in.Subnet6 != "" || in.Gateway6 != "") {
		return nil, badNetworkInput("ipv6")
	}
	if in.Subnet6 != "" {
		p, ok := parseNetworkSubnet(in.Subnet6, true)
		if !ok {
			return nil, badNetworkInput("subnet6")
		}
		subnet6 = p
		params["subnet6"] = p.String()
	}
	if in.Gateway6 != "" {
		gw, ok := parseNetworkIPv6(in.Gateway6)
		if !ok || !subnet6.IsValid() || !subnet6.Contains(gw) {
			return nil, badNetworkInput("gateway6")
		}
		params["gateway6"] = gw.String()
	}

	aux, err := networkAuxAddresses(in.AuxAddresses, subnet, subnet6)
	if err != nil {
		return nil, err
	}
	params["auxaddress"] = aux
	return params, nil
}

// networkAuxAddresses는 보조 주소("이름=IP"를 쉼표로 이은 값)를 검사해 다시 쓴다. 빈 항목은 버린다.
func networkAuxAddresses(s string, subnet, subnet6 netip.Prefix) (string, error) {
	var out, names []string
	for _, entry := range strings.Split(s, ",") {
		entry = strings.TrimSpace(entry)
		if entry == "" {
			continue
		}
		name, ip, ok := strings.Cut(entry, "=")
		name, ip = strings.TrimSpace(name), strings.TrimSpace(ip)
		if !ok || !networkAuxNamePattern.MatchString(name) || slices.Contains(names, name) {
			return "", badNetworkInput("auxAddresses")
		}
		var in bool
		if a, ok4 := parseNetworkIPv4(ip); ok4 {
			in = subnet.IsValid() && subnet.Contains(a)
			ip = a.String()
		} else if a, ok6 := parseNetworkIPv6(ip); ok6 {
			in = subnet6.IsValid() && subnet6.Contains(a)
			ip = a.String()
		}
		if !in {
			return "", badNetworkInput("auxAddresses")
		}
		names = append(names, name)
		out = append(out, name+"="+ip)
	}
	if len(out) > maxNetworkAux {
		return "", badNetworkInput("auxAddresses")
	}
	return strings.Join(out, ","), nil
}
