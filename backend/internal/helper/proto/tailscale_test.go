package proto

import (
	"net/netip"
	"strings"
	"testing"
)

func TestValidTailscaleHostname(t *testing.T) {
	for _, ok := range []string{"", "nas", "nas-1", "a", strings.Repeat("a", 63), "0nas"} {
		if !ValidTailscaleHostname(ok) {
			t.Errorf("%q rejected", ok)
		}
	}
	for _, bad := range []string{"NAS", "nas_1", "-nas", "nas-", "nas.local", "nas 1", strings.Repeat("a", 64), "--operator=x", "한글"} {
		if ValidTailscaleHostname(bad) {
			t.Errorf("%q accepted", bad)
		}
	}
}

func TestValidTailscaleRoute(t *testing.T) {
	for _, ok := range []string{"192.168.10.0/24", "10.0.0.0/8", "192.168.10.7/32", "fd00:1::/64", "2001:db8::/32"} {
		if p, valid := ValidTailscaleRoute(ok); !valid || p.String() != ok {
			t.Errorf("%q: %v %v", ok, p, valid)
		}
	}
	for _, bad := range []string{
		"", "192.168.10.0", "192.168.10.5/24", "0.0.0.0/0", "::/0", "100.64.0.0/10", "100.101.0.0/16", "64.0.0.0/2",
		"fd7a:115c:a1e0::/48", "fd7a::/16", "::ffff:192.168.10.0/120", "fe80::/64%eth0", "192.168.10.0/24,10.0.0.0/8",
	} {
		if _, valid := ValidTailscaleRoute(bad); valid {
			t.Errorf("%q accepted", bad)
		}
	}
}

func TestIsTailscaleIP(t *testing.T) {
	for _, s := range []string{"100.64.0.1", "100.127.255.254", "fd7a:115c:a1e0::1", "::ffff:100.100.1.2"} {
		if !IsTailscaleIP(netip.MustParseAddr(s)) {
			t.Errorf("%s rejected", s)
		}
	}
	for _, s := range []string{"100.63.255.255", "100.128.0.0", "192.168.10.1", "fd7a:115c:a1e1::1"} {
		if IsTailscaleIP(netip.MustParseAddr(s)) {
			t.Errorf("%s accepted", s)
		}
	}
}

func TestValidTailscaleSet(t *testing.T) {
	s := func(v string) *string { return &v }
	b := func(v bool) *bool { return &v }
	routes := func(r ...string) *[]string { return &r }
	for _, ok := range []TailscaleSetParams{
		{SSH: b(false)},
		{Hostname: s("")},
		{AdvertiseRoutes: routes()},
		{AdvertiseRoutes: routes("192.168.10.0/24", "fd00:1::/64")},
		{ExitNode: s("")},
		{ExitNode: s("100.90.4.5"), ExitNodeAllowLANAccess: b(true)},
		{ExitNode: s("fd7a:115c:a1e0::5"), AdvertiseExitNode: b(false)},
		{ExitNode: s(""), AdvertiseExitNode: b(true)},
	} {
		if !ValidTailscaleSet(ok) {
			t.Errorf("%+v rejected", ok)
		}
	}
	many := make([]string, MaxTailscaleRoutes+1)
	for i := range many {
		many[i] = netip.PrefixFrom(netip.AddrFrom4([4]byte{10, byte(i), 0, 0}), 16).String()
	}
	for _, bad := range []TailscaleSetParams{
		{},
		{Hostname: s("NAS")},
		{AdvertiseRoutes: &many},
		{AdvertiseRoutes: routes("192.168.10.0/24", "192.168.10.0/24")},
		{AdvertiseRoutes: routes("10.000.0.0/8")},
		{ExitNode: s("192.168.10.1")},
		{ExitNode: s("100.90.04.5")},
		{ExitNode: s("vps-exit")},
		{ExitNode: s("100.90.4.5"), AdvertiseExitNode: b(true)},
	} {
		if ValidTailscaleSet(bad) {
			t.Errorf("%+v accepted", bad)
		}
	}
}
