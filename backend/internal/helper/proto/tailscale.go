package proto

import (
	"net/netip"
	"regexp"
	"slices"
)

// Tailscale root 연산. worker가 정한 경로의 root 소유 tailscale CLI를 셸 없이 고정 인자로 실행한다(받는 값은 아래
// 타입의 필드뿐이고 worker가 다시 검사한다).
const (
	// ActionTailscaleUp은 Tailscale에 연결한다. 로그인이 필요하면 로그인 주소를 돌려준다. 설정은 바꾸지 않는다.
	ActionTailscaleUp = "tailscale.up"
	// ActionTailscaleDown은 연결을 끊는다(로그인은 남는다).
	ActionTailscaleDown = "tailscale.down"
	// ActionTailscaleLogout은 로그아웃한다(이 기기의 노드 키가 만료된다).
	ActionTailscaleLogout = "tailscale.logout"
	// ActionTailscaleSet은 정한 설정만 바꾼다(TailscaleSetParams).
	ActionTailscaleSet = "tailscale.set"
)

// Tailscale 연산의 오류 코드
const (
	// CodeTailscaleUnavailable은 tailscale CLI가 없거나 믿을 수 없는 곳에 있거나, tailscaled에 닿지 못했다는 뜻이다.
	CodeTailscaleUnavailable = "tailscale_unavailable"
	// CodeTailscaleFailed는 CLI가 요청을 거절했거나 실패했다는 뜻이다. CLI의 문구는 도우미 로그에만 남는다.
	CodeTailscaleFailed = "tailscale_failed"
	// CodeTailscaleManual은 로그인에 필요한 설정을 도우미가 옮겨 적을 수 없어(get이 알려 주지 않는 광고 태그, 제어 서버
	// 주소) tailscale up이 거절했다는 뜻이다. 관리자가 SSH에서 직접 로그인해야 한다.
	CodeTailscaleManual = "tailscale_manual"
)

// TailscaleUpResult는 tailscale.up의 결과다.
type TailscaleUpResult struct {
	// BackendState는 연산을 마친 뒤 CLI가 알려 준 상태다(Running, NeedsLogin, Starting 등). 모르면 비어 있다.
	BackendState string `json:"backendState,omitempty"`
	// AuthURL은 로그인이 필요할 때의 로그인 주소다. 이 주소를 연 사람의 테일넷에 이 기기가 붙으므로 로그·감사 기록에
	// 남기지 않고 요청한 관리자에게만 준다.
	AuthURL string `json:"authUrl,omitempty"`
}

// TailscaleSetParams는 tailscale.set의 인자다. nil인 필드는 바꾸지 않는다. ValidTailscaleSet을 만족해야 한다.
type TailscaleSetParams struct {
	// Hostname은 기기 이름이다. 빈 문자열이면 OS 호스트 이름을 쓴다.
	Hostname     *string `json:"hostname,omitempty"`
	AcceptDNS    *bool   `json:"acceptDns,omitempty"`
	AcceptRoutes *bool   `json:"acceptRoutes,omitempty"`
	ShieldsUp    *bool   `json:"shieldsUp,omitempty"`
	// AdvertiseRoutes는 광고할 서브넷 경로 전체다. 빈 목록이면 광고하지 않는다.
	AdvertiseRoutes   *[]string `json:"advertiseRoutes,omitempty"`
	AdvertiseExitNode *bool     `json:"advertiseExitNode,omitempty"`
	// ExitNode는 쓸 출구 노드의 Tailscale IP다. 빈 문자열이면 출구 노드를 쓰지 않는다.
	ExitNode               *string `json:"exitNode,omitempty"`
	ExitNodeAllowLANAccess *bool   `json:"exitNodeAllowLanAccess,omitempty"`
	SSH                    *bool   `json:"ssh,omitempty"`
	AutoUpdate             *bool   `json:"autoUpdate,omitempty"`
	UpdateCheck            *bool   `json:"updateCheck,omitempty"`
	WebClient              *bool   `json:"webClient,omitempty"`
	SNATSubnetRoutes       *bool   `json:"snatSubnetRoutes,omitempty"`
	StatefulFiltering      *bool   `json:"statefulFiltering,omitempty"`
}

// MaxTailscaleRoutes는 한 번에 광고할 수 있는 서브넷 경로의 최대 수다.
const MaxTailscaleRoutes = 64

var tailscaleHostname = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`)

// Tailscale이 기기 주소로 쓰는 범위(CGNAT 100.64.0.0/10, ULA fd7a:115c:a1e0::/48)
var (
	TailscaleIPv4Range = netip.MustParsePrefix("100.64.0.0/10")
	TailscaleIPv6Range = netip.MustParsePrefix("fd7a:115c:a1e0::/48")
)

// IsTailscaleIP는 ip가 Tailscale 기기 주소 범위 안인지다.
func IsTailscaleIP(ip netip.Addr) bool {
	ip = ip.Unmap()
	return TailscaleIPv4Range.Contains(ip) || TailscaleIPv6Range.Contains(ip)
}

// ValidTailscaleHostname은 기기 이름이 DNS 라벨 하나(소문자·숫자·'-', 63자까지, '-'로 시작·끝나지 않음)이거나
// 빈 문자열인지다. CLI는 대문자·밑줄도 받아 고쳐 쓰지만 보이는 이름과 저장되는 이름이 달라지지 않게 좁게 받는다.
func ValidTailscaleHostname(s string) bool { return s == "" || tailscaleHostname.MatchString(s) }

// ValidTailscaleRoute는 광고할 서브넷 경로 하나를 검사하고 정규형을 돌려준다. 호스트 비트가 없는 CIDR이어야 하고,
// 기본 경로(출구 노드 광고로 한다)와 Tailscale 주소 범위와 겹치는 경로는 받지 않는다.
func ValidTailscaleRoute(s string) (netip.Prefix, bool) {
	p, err := netip.ParsePrefix(s)
	if err != nil || p.Addr().Zone() != "" || p != p.Masked() || p.Bits() == 0 || p.Addr().Is4In6() {
		return netip.Prefix{}, false
	}
	if p.Overlaps(TailscaleIPv4Range) || p.Overlaps(TailscaleIPv6Range) {
		return netip.Prefix{}, false
	}
	return p, true
}

// ValidTailscaleSet은 tailscale.set 인자를 검사한다. 바꿀 설정이 하나 이상이어야 하고, 경로는 MaxTailscaleRoutes개까지
// 겹치지 않아야 하며, 출구 노드는 Tailscale IP여야 한다. 출구 노드를 쓰면서 출구 노드로 광고하는 요청은 CLI도
// 거절하므로 미리 거절한다.
func ValidTailscaleSet(p TailscaleSetParams) bool {
	if p == (TailscaleSetParams{}) {
		return false
	}
	if p.Hostname != nil && !ValidTailscaleHostname(*p.Hostname) {
		return false
	}
	if p.AdvertiseRoutes != nil {
		routes := *p.AdvertiseRoutes
		if len(routes) > MaxTailscaleRoutes {
			return false
		}
		seen := make([]netip.Prefix, 0, len(routes))
		for _, r := range routes {
			pr, ok := ValidTailscaleRoute(r)
			if !ok || pr.String() != r || slices.Contains(seen, pr) {
				return false
			}
			seen = append(seen, pr)
		}
	}
	if p.ExitNode != nil && *p.ExitNode != "" {
		ip, err := netip.ParseAddr(*p.ExitNode)
		if err != nil || ip.Zone() != "" || ip.String() != *p.ExitNode || !IsTailscaleIP(ip) {
			return false
		}
		if p.AdvertiseExitNode != nil && *p.AdvertiseExitNode {
			return false
		}
	}
	return true
}
