package tailscale

import (
	"bufio"
	"encoding/binary"
	"encoding/hex"
	"io"
	"io/fs"
	"net/netip"
	"slices"
	"strconv"
	"strings"

	"maru/backend/internal/api"
	"maru/backend/internal/helper/proto"
)

// 호스트 정보는 /proc에서 직접 읽는다. maru 유닛은 AF_NETLINK가 막혀 있어 net.Interfaces()가 실패한다.

// readHost는 proc(/proc을 뿌리로 하는 fs.FS)에서 IP 포워딩과 LAN 서브넷을 읽는다. 읽지 못한 값은 비운다.
func readHost(proc fs.FS) api.TailscaleHost {
	out := api.TailscaleHost{LAN: []api.TailscaleLAN{}}
	out.IPv4Forwarding = readFlag(proc, "sys/net/ipv4/ip_forward")
	out.IPv6Forwarding = readFlag(proc, "sys/net/ipv6/conf/all/forwarding")
	if f, err := proc.Open("net/route"); err == nil {
		out.LAN = append(out.LAN, parseRoute(f)...)
		f.Close()
	}
	if f, err := proc.Open("net/if_inet6"); err == nil {
		out.LAN = append(out.LAN, parseIfInet6(f)...)
		f.Close()
	}
	return out
}

func readFlag(proc fs.FS, name string) *bool {
	b, err := fs.ReadFile(proc, name)
	if err != nil {
		return nil
	}
	v := strings.TrimSpace(string(b))
	if v != "0" && v != "1" {
		return nil
	}
	on := v == "1"
	return &on
}

// skipInterface는 LAN이 아닌 인터페이스(루프백, Tailscale, 컨테이너·가상 머신 브리지와 그 짝)인지다. 일반 브리지(br0)는
// LAN이다(Docker 네트워크는 br-<id>, LXC·LXD·Incus는 lxcbr0·lxdbr0·incusbr0).
func skipInterface(name string) bool {
	if name == "lo" {
		return true
	}
	for _, p := range []string{"tailscale", "docker", "br-", "veth", "virbr", "vnet", "lxcbr", "lxdbr", "incusbr", "cni", "flannel", "podman", "cali", "vxlan", "kube"} {
		if strings.HasPrefix(name, p) {
			return true
		}
	}
	return false
}

// parseRoute는 /proc/net/route에서 게이트웨이 없이 붙은 IPv4 경로(연결된 서브넷)를 읽는다. 주소는 리틀 엔디언 16진수다.
// 호스트 경로(RTF_HOST, DHCP가 게이트웨이까지 만드는 /32 등)는 서브넷이 아니므로 뺀다.
func parseRoute(r io.Reader) []api.TailscaleLAN {
	var out []api.TailscaleLAN
	sc := bufio.NewScanner(r)
	sc.Scan() // 머리 줄
	for sc.Scan() {
		f := strings.Fields(sc.Text())
		if len(f) < 8 || skipInterface(f[0]) {
			continue
		}
		dst, ok1 := hexIPv4(f[1])
		gw, ok2 := hexIPv4(f[2])
		mask, ok3 := hexIPv4(f[7])
		flags, err := strconv.ParseUint(f[3], 16, 32)
		if !ok1 || !ok2 || !ok3 || err != nil || flags&rtfUp == 0 || flags&rtfHost != 0 || !gw.IsUnspecified() {
			continue
		}
		bits := maskBits(mask)
		if bits <= 0 {
			continue
		}
		p := netip.PrefixFrom(dst, bits).Masked()
		if dst.IsLoopback() || dst.IsLinkLocalUnicast() || proto.IsTailscaleIP(dst) {
			continue
		}
		out = appendLAN(out, f[0], p)
	}
	return out
}

// 경로 플래그(linux/route.h)
const (
	rtfUp   = 0x1
	rtfHost = 0x4
)

func hexIPv4(s string) (netip.Addr, bool) {
	b, err := hex.DecodeString(s)
	if err != nil || len(b) != 4 {
		return netip.Addr{}, false
	}
	var a [4]byte
	binary.LittleEndian.PutUint32(a[:], binary.BigEndian.Uint32(b))
	return netip.AddrFrom4(a), true
}

// maskBits는 연속된 넷마스크의 비트 수다. 연속되지 않으면 -1이다.
func maskBits(m netip.Addr) int {
	v := binary.BigEndian.Uint32(m.AsSlice())
	bits := 0
	for v&0x80000000 != 0 {
		bits++
		v <<= 1
	}
	if v != 0 {
		return -1
	}
	return bits
}

// parseIfInet6은 /proc/net/if_inet6에서 전역 범위(ULA 포함) 주소의 서브넷을 읽는다.
// 꼴: <주소 32자리> <인터페이스 번호> <접두사 길이> <범위> <플래그> <이름> (숫자는 16진수).
func parseIfInet6(r io.Reader) []api.TailscaleLAN {
	var out []api.TailscaleLAN
	sc := bufio.NewScanner(r)
	for sc.Scan() {
		f := strings.Fields(sc.Text())
		if len(f) < 6 || skipInterface(f[5]) {
			continue
		}
		b, err := hex.DecodeString(f[0])
		plen, err2 := strconv.ParseUint(f[2], 16, 8)
		scope, err3 := strconv.ParseUint(f[3], 16, 8)
		if err != nil || len(b) != 16 || err2 != nil || err3 != nil || scope != 0 || plen == 0 || plen >= 128 {
			continue
		}
		addr := netip.AddrFrom16([16]byte(b))
		if proto.IsTailscaleIP(addr) {
			continue
		}
		out = appendLAN(out, f[5], netip.PrefixFrom(addr, int(plen)).Masked())
	}
	return out
}

func appendLAN(out []api.TailscaleLAN, iface string, p netip.Prefix) []api.TailscaleLAN {
	lan := api.TailscaleLAN{Interface: iface, Subnet: p.String()}
	if slices.Contains(out, lan) {
		return out
	}
	return append(out, lan)
}
