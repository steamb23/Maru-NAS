package tailscale

import (
	"bufio"
	"bytes"
	"encoding/json"
	"net/netip"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"maru/backend/internal/api"
)

// CLI의 --json 출력은 "형식이 바뀔 수 있다"고 경고한다. 필요한 필드만 관대하게 읽고, 없는 필드는 비운다. 아래 구조체에는
// 로그인 주소(AuthURL) 필드를 두지 않아 읽은 값에 섞이지 않게 한다.

type rawStatus struct {
	Version        string
	BackendState   string
	Self           *rawPeer
	Health         []string
	MagicDNSSuffix string
	CurrentTailnet *struct {
		Name            string
		MagicDNSSuffix  string
		MagicDNSEnabled bool
	}
	Peer          map[string]*rawPeer
	User          map[string]struct{ LoginName string }
	ClientVersion *struct {
		RunningLatest bool
		LatestVersion string
	}
}

type rawPeer struct {
	ID             string
	HostName       string
	DNSName        string
	OS             string
	UserID         int64
	TailscaleIPs   []string
	AllowedIPs     []string
	Tags           []string
	PrimaryRoutes  []string
	CurAddr        string
	Relay          string
	PeerRelay      string
	RxBytes        int64
	TxBytes        int64
	LastSeen       time.Time
	Online         bool
	ExitNode       bool
	ExitNodeOption bool
	Active         bool
	Expired        bool
	KeyExpiry      *time.Time
}

// parseStatus는 status --json을 현황으로 옮긴다. Daemon은 running이다.
func parseStatus(b []byte) (api.TailscaleData, error) {
	var raw rawStatus
	if err := json.Unmarshal(b, &raw); err != nil {
		return api.TailscaleData{}, err
	}
	out := api.TailscaleData{
		Daemon:       "running",
		BackendState: raw.BackendState,
		Version:      shortVersion(raw.Version),
		Peers:        []api.TailscaleDevice{},
		Health:       slices.Clone(raw.Health),
	}
	if out.Health == nil {
		out.Health = []string{}
	}
	if cv := raw.ClientVersion; cv != nil && !cv.RunningLatest && cv.LatestVersion != "" {
		out.LatestVersion = cv.LatestVersion
	}
	suffix := strings.TrimSuffix(raw.MagicDNSSuffix, ".")
	if t := raw.CurrentTailnet; t != nil {
		s := strings.TrimSuffix(t.MagicDNSSuffix, ".")
		out.Tailnet = &api.TailscaleTailnet{
			Name:            t.Name,
			MagicDNSSuffix:  s,
			MagicDNSEnabled: t.MagicDNSEnabled,
			AdminConsole:    strings.HasSuffix(s, ".ts.net"),
		}
		suffix = s
	}
	owner := func(p *rawPeer) string {
		if len(p.Tags) > 0 {
			return ""
		}
		return raw.User[strconv.FormatInt(p.UserID, 10)].LoginName
	}
	if raw.Self != nil {
		d := device(raw.Self, suffix, owner(raw.Self))
		d.ExitNode = false
		out.Self = &d
		out.ExitNodeApproved = slices.Contains(raw.Self.AllowedIPs, "0.0.0.0/0") && slices.Contains(raw.Self.AllowedIPs, "::/0")
	}
	for _, p := range raw.Peer {
		if p != nil {
			out.Peers = append(out.Peers, device(p, suffix, owner(p)))
		}
	}
	slices.SortFunc(out.Peers, func(a, b api.TailscaleDevice) int {
		return strings.Compare(a.Name+"\x00"+a.ID, b.Name+"\x00"+b.ID)
	})
	return out, nil
}

func device(p *rawPeer, suffix, owner string) api.TailscaleDevice {
	dns := strings.TrimSuffix(p.DNSName, ".")
	name := p.HostName
	if dns != "" {
		name, _, _ = strings.Cut(dns, ".")
	}
	d := api.TailscaleDevice{
		ID:             p.ID,
		Name:           name,
		HostName:       p.HostName,
		DNSName:        dns,
		OS:             p.OS,
		Addresses:      slices.Clone(p.TailscaleIPs),
		Online:         p.Online,
		Relay:          p.Relay,
		Expired:        p.Expired,
		RxBytes:        p.RxBytes,
		TxBytes:        p.TxBytes,
		ExitNode:       p.ExitNode,
		ExitNodeOption: p.ExitNodeOption,
		Routes:         slices.Clone(p.PrimaryRoutes),
		Tags:           slices.Clone(p.Tags),
		Owner:          owner,
	}
	if d.Addresses == nil {
		d.Addresses = []string{}
	}
	switch {
	case !p.Online:
	case !p.Active:
		d.Connection = "idle"
	case p.CurAddr != "":
		d.Connection = "direct"
	case p.PeerRelay != "":
		d.Connection = "peer-relay"
	default:
		d.Connection = "relay"
	}
	if !p.Online && !p.LastSeen.IsZero() {
		d.LastSeen = p.LastSeen.UTC().Format(time.RFC3339)
	}
	if p.KeyExpiry != nil && !p.KeyExpiry.IsZero() {
		d.KeyExpiry = p.KeyExpiry.UTC().Format(time.RFC3339)
	}
	return d
}

// shortVersion은 1.104.7-t…-g… 꼴의 버전에서 빌드 꼬리표를 뺀다.
func shortVersion(v string) string {
	short, _, _ := strings.Cut(v, "-")
	return short
}

// parsePrefs는 get --json을 설정으로 옮긴다. 키는 tailscale set의 플래그 이름이다.
func parsePrefs(b []byte) (api.TailscalePrefs, error) {
	var raw struct {
		Hostname               string `json:"hostname"`
		AcceptDNS              bool   `json:"accept-dns"`
		AcceptRoutes           bool   `json:"accept-routes"`
		ShieldsUp              bool   `json:"shields-up"`
		AdvertiseRoutes        string `json:"advertise-routes"`
		AdvertiseExitNode      bool   `json:"advertise-exit-node"`
		ExitNode               string `json:"exit-node"`
		ExitNodeAllowLANAccess bool   `json:"exit-node-allow-lan-access"`
		SSH                    bool   `json:"ssh"`
		AutoUpdate             bool   `json:"auto-update"`
		UpdateCheck            bool   `json:"update-check"`
		WebClient              bool   `json:"webclient"`
		SNATSubnetRoutes       bool   `json:"snat-subnet-routes"`
		StatefulFiltering      bool   `json:"stateful-filtering"`
		NetfilterMode          string `json:"netfilter-mode"`
		Operator               string `json:"operator"`
	}
	if err := json.Unmarshal(b, &raw); err != nil {
		return api.TailscalePrefs{}, err
	}
	routes := []string{}
	for r := range strings.SplitSeq(raw.AdvertiseRoutes, ",") {
		if r = strings.TrimSpace(r); r != "" {
			routes = append(routes, r)
		}
	}
	return api.TailscalePrefs{
		Hostname:               raw.Hostname,
		AcceptDNS:              raw.AcceptDNS,
		AcceptRoutes:           raw.AcceptRoutes,
		ShieldsUp:              raw.ShieldsUp,
		AdvertiseRoutes:        routes,
		AdvertiseExitNode:      raw.AdvertiseExitNode,
		ExitNode:               raw.ExitNode,
		ExitNodeAllowLANAccess: raw.ExitNodeAllowLANAccess,
		SSH:                    raw.SSH,
		AutoUpdate:             raw.AutoUpdate,
		UpdateCheck:            raw.UpdateCheck,
		WebClient:              raw.WebClient,
		SNATSubnetRoutes:       raw.SNATSubnetRoutes,
		StatefulFiltering:      raw.StatefulFiltering,
		NetfilterMode:          raw.NetfilterMode,
		Operator:               raw.Operator,
	}, nil
}

// parseDNS는 dns status --json을 옮긴다.
func parseDNS(b []byte) (api.TailscaleDNS, error) {
	type resolver struct{ Addr string }
	var raw struct {
		CurrentTailnet *struct{ MagicDNSEnabled bool }
		Resolvers      []resolver
		SplitDNSRoutes map[string][]resolver
		SearchDomains  []string
		SystemDNS      *struct{ Nameservers []string }
	}
	if err := json.Unmarshal(b, &raw); err != nil {
		return api.TailscaleDNS{}, err
	}
	addrs := func(rs []resolver) []string {
		out := []string{}
		for _, r := range rs {
			if r.Addr != "" {
				out = append(out, r.Addr)
			}
		}
		return out
	}
	out := api.TailscaleDNS{
		MagicDNS:          raw.CurrentTailnet != nil && raw.CurrentTailnet.MagicDNSEnabled,
		Resolvers:         addrs(raw.Resolvers),
		SplitDNS:          []api.TailscaleSplitDNS{},
		SearchDomains:     []string{},
		SystemNameservers: []string{},
	}
	for _, d := range raw.SearchDomains {
		out.SearchDomains = append(out.SearchDomains, strings.TrimSuffix(d, "."))
	}
	for domain, rs := range raw.SplitDNSRoutes {
		out.SplitDNS = append(out.SplitDNS, api.TailscaleSplitDNS{Domain: strings.TrimSuffix(domain, "."), Resolvers: addrs(rs)})
	}
	slices.SortFunc(out.SplitDNS, func(a, b api.TailscaleSplitDNS) int { return strings.Compare(a.Domain, b.Domain) })
	if raw.SystemDNS != nil {
		out.SystemNameservers = append(out.SystemNameservers, raw.SystemDNS.Nameservers...)
	}
	return out, nil
}

// parseServe는 serve status --json(ipn.ServeConfig)에서 공유 중인 포트를 읽는다. Funnel은 AllowFunnel의 host:port가
// 그 포트인 것이다. 포그라운드 serve(Foreground)도 포함한다.
func parseServe(b []byte) (api.TailscaleServe, error) {
	type handler struct {
		HTTPS        bool
		HTTP         bool
		TCPForward   string
		TerminateTLS string
	}
	type config struct {
		TCP         map[string]handler
		AllowFunnel map[string]bool
		Foreground  map[string]json.RawMessage
	}
	var raw config
	if err := json.Unmarshal(b, &raw); err != nil {
		return api.TailscaleServe{}, err
	}
	out := api.TailscaleServe{Entries: []api.TailscaleServeEntry{}}
	add := func(c config) {
		funnel := map[int]bool{}
		for hp, on := range c.AllowFunnel {
			i := strings.LastIndex(hp, ":")
			if n, err := strconv.Atoi(hp[i+1:]); on && i >= 0 && err == nil {
				funnel[n] = true
			}
		}
		for p, h := range c.TCP {
			port, err := strconv.Atoi(p)
			if err != nil {
				continue
			}
			e := api.TailscaleServeEntry{Port: port, Funnel: funnel[port]}
			switch {
			case h.HTTPS:
				e.Protocol = "https"
			case h.HTTP:
				e.Protocol = "http"
			case h.TCPForward != "" && h.TerminateTLS != "":
				e.Protocol = "tls-terminated-tcp"
			case h.TCPForward != "":
				e.Protocol = "tcp"
			default:
				continue
			}
			out.Entries = append(out.Entries, e)
		}
	}
	add(raw)
	for _, fg := range raw.Foreground {
		var c config
		if json.Unmarshal(fg, &c) == nil {
			add(c)
		}
	}
	slices.SortFunc(out.Entries, func(a, b api.TailscaleServeEntry) int { return a.Port - b.Port })
	out.Entries = slices.CompactFunc(out.Entries, func(a, b api.TailscaleServeEntry) bool { return a.Port == b.Port })
	return out, nil
}

// parseLock은 lock status --json을 읽는다.
func parseLock(b []byte) (api.TailscaleLock, error) {
	var raw struct{ Enabled bool }
	if err := json.Unmarshal(b, &raw); err != nil {
		return api.TailscaleLock{}, err
	}
	return api.TailscaleLock{Enabled: raw.Enabled}, nil
}

// pongLine은 ping의 답 한 줄이다: pong from <이름> (<IP>[, <포트>]) via <경로> in <지연>.
var pongLine = regexp.MustCompile(`^pong from \S+ \(([^,)]+)(?:, \d+)?\) via (.+) in (\S+)$`)

// parsePing은 ping의 stdout에서 답과 시간 초과 줄만 센다. 그 밖의 줄(로그아웃 상태의 로그인 주소 등)은 읽지 않는다.
// ip는 보낸 대상이고, 다른 주소에서 온 답은 버린다.
func parsePing(stdout []byte, ip string) api.TailscalePingResult {
	out := api.TailscalePingResult{Replies: []api.TailscalePingReply{}}
	sc := bufio.NewScanner(bytes.NewReader(stdout))
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "ping "+strconv.Quote(ip)+" timed out" {
			out.TimedOut++
			continue
		}
		m := pongLine.FindStringSubmatch(line)
		if m == nil || m[1] != ip {
			continue
		}
		latency, err := time.ParseDuration(m[3])
		if err != nil {
			continue
		}
		r := api.TailscalePingReply{LatencyMs: float64(latency) / float64(time.Millisecond)}
		via := m[2]
		switch {
		case strings.HasPrefix(via, "DERP(") && strings.HasSuffix(via, ")"):
			r.Path, r.Via = "derp", via[len("DERP("):len(via)-1]
		case strings.HasPrefix(via, "peer-relay(") && strings.HasSuffix(via, ")"):
			r.Path, r.Via = "peer-relay", via[len("peer-relay("):len(via)-1]
		default:
			if _, err := netip.ParseAddrPort(via); err != nil {
				continue
			}
			r.Path, r.Via = "direct", via
		}
		out.Replies = append(out.Replies, r)
	}
	return out
}
