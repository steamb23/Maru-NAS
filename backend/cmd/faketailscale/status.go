package main

import (
	"slices"
	"strconv"
	"time"
)

// 출력 구조체는 Tailscale 1.104.7의 ipnstate.Status·PeerStatus, tsdnsjsonv0.StatusResponse와 필드 이름·순서·생략
// 규칙이 같다(여기서 쓰지 않는 필드는 뺐다).

type statusOut struct {
	Version        string
	TUN            bool
	BackendState   string
	HaveNodeKey    bool `json:",omitempty"`
	AuthURL        string
	TailscaleIPs   []string
	Self           *peerOut
	ExitNodeStatus *exitNodeOut `json:"ExitNodeStatus,omitempty"`
	Health         []string
	MagicDNSSuffix string
	CurrentTailnet *tailnetOut
	CertDomains    []string
	ExtraRecords   []any
	Peer           map[string]*peerOut
	User           map[string]userOut
	ClientVersion  *clientVersionOut
}

type tailnetOut struct {
	Name            string
	StableID        string
	MagicDNSSuffix  string
	MagicDNSEnabled bool
}

type exitNodeOut struct {
	ID           string
	Online       bool
	TailscaleIPs []string
}

type peerOut struct {
	ID                  string
	NodeID              int64
	PublicKey           string
	HostName            string
	DNSName             string
	OS                  string
	UserID              int64
	TailscaleIPs        []string
	AllowedIPs          []string `json:",omitempty"`
	Tags                []string `json:",omitempty"`
	PrimaryRoutes       []string `json:",omitempty"`
	Addrs               []string
	CurAddr             string
	Relay               string
	PeerRelay           string
	RxBytes             int64
	TxBytes             int64
	Created             time.Time
	LastWrite           time.Time
	LastSeen            time.Time
	LastHandshake       time.Time
	Online              bool
	ExitNode            bool
	ExitNodeOption      bool
	Active              bool
	PeerAPIURL          []string
	TaildropTarget      int
	NoFileSharingReason string
	InNetworkMap        bool
	InMagicSock         bool
	InEngine            bool
	Expired             bool       `json:",omitempty"`
	KeyExpiry           *time.Time `json:",omitempty"`
}

type userOut struct {
	ID          int64
	LoginName   string
	DisplayName string
}

type clientVersionOut struct {
	RunningLatest bool   `json:",omitempty"`
	LatestVersion string `json:",omitempty"`
}

func hostIPs(v4, v6 string) []string { return []string{v4 + "/32", v6 + "/128"} }

// statusJSON은 지금 상태의 status --json이다.
func statusJSON(st *state, now time.Time) statusOut {
	out := statusOut{
		Version:      fakeVersion,
		TUN:          true,
		BackendState: st.Backend,
		HaveNodeKey:  st.LoggedIn,
		AuthURL:      st.AuthURL,
		Health:       slices.Clone(st.Health),
	}
	if out.Health == nil {
		out.Health = []string{}
	}
	created := st.Started.Add(-200 * 24 * time.Hour)
	keyExpiry := st.Started.Add(150 * 24 * time.Hour)
	elapsed := int64(now.Sub(st.Started) / time.Second)
	self := &peerOut{
		ID:                  stableID(selfOSName),
		NodeID:              7001,
		PublicKey:           nodeKey(selfOSName),
		HostName:            st.hostName(),
		OS:                  "linux",
		UserID:              ownerUserID,
		Addrs:               []string{"198.51.100.20:41641", "192.168.10.5:41641"},
		Relay:               derpHome,
		PeerAPIURL:          []string{},
		NoFileSharingReason: "",
		InNetworkMap:        true,
	}
	out.Self = self
	if st.Backend == stateNeedsLogin || st.Backend == stateNoState {
		// 로그아웃한 기기는 주소·테일넷·기기 목록이 없다.
		self.ID, self.NodeID, self.UserID = "", 0, 0
		self.Addrs, self.Relay, self.InNetworkMap = nil, "", false
		return out
	}
	suffix := magicDNS
	out.MagicDNSSuffix = suffix
	out.CurrentTailnet = &tailnetOut{Name: tailnetName, StableID: "TFakeTailnet01", MagicDNSSuffix: suffix, MagicDNSEnabled: true}
	out.TailscaleIPs = []string{selfIPv4, selfIPv6}
	self.DNSName = dnsLabel(st.hostName()) + "." + suffix + "."
	self.TailscaleIPs = []string{selfIPv4, selfIPv6}
	self.Created = created
	self.KeyExpiry = &keyExpiry
	allowed := hostIPs(selfIPv4, selfIPv6)
	primary := st.primaryRoutes()
	allowed = append(allowed, primary...)
	if st.flag("advertise-exit-node") && st.ApprovedExitNode {
		allowed = append(allowed, "0.0.0.0/0", "::/0")
	}
	self.AllowedIPs = allowed
	self.PrimaryRoutes = primary
	out.User = map[string]userOut{
		strconv.Itoa(ownerUserID):  {ID: ownerUserID, LoginName: "demo@example.com", DisplayName: "Demo User"},
		strconv.Itoa(friendUserID): {ID: friendUserID, LoginName: "friend@example.org", DisplayName: "Friend"},
	}
	if len(st.Serve) > 0 {
		out.CertDomains = []string{dnsLabel(st.hostName()) + "." + suffix}
	}
	if st.Backend != stateRunning {
		return out
	}
	self.Online, self.Active, self.InMagicSock, self.InEngine = true, true, true, true
	self.PeerAPIURL = []string{"http://" + selfIPv4 + ":36017", "http://[" + selfIPv6 + "]:36017"}
	self.RxBytes, self.TxBytes = 0, 0
	if st.LatestVersion != "" {
		out.ClientVersion = &clientVersionOut{LatestVersion: st.LatestVersion}
	} else {
		out.ClientVersion = &clientVersionOut{RunningLatest: true}
	}
	exitIP := st.str("exit-node")
	out.Peer = map[string]*peerOut{}
	for i, p := range peers {
		po := &peerOut{
			ID:             stableID(p.name),
			NodeID:         int64(7101 + i),
			PublicKey:      nodeKey(p.name),
			HostName:       p.name,
			DNSName:        p.name + "." + suffix + ".",
			OS:             p.os,
			UserID:         p.user,
			TailscaleIPs:   []string{p.v4, p.v6},
			AllowedIPs:     append(hostIPs(p.v4, p.v6), p.routes...),
			Tags:           slices.Clone(p.tags),
			PrimaryRoutes:  slices.Clone(p.routes),
			Relay:          p.relay,
			Created:        created.Add(time.Duration(i+1) * 24 * time.Hour),
			Online:         p.online,
			ExitNode:       exitIP != "" && (exitIP == p.v4 || exitIP == p.v6),
			ExitNodeOption: p.exitOption,
			Active:         p.online,
			PeerAPIURL:     []string{"http://" + p.v4 + ":36017", "http://[" + p.v6 + "]:36017"},
			InNetworkMap:   true,
			InMagicSock:    p.online,
			InEngine:       p.online,
		}
		if p.exitOption {
			po.AllowedIPs = append(po.AllowedIPs, "0.0.0.0/0", "::/0")
		}
		if len(p.tags) == 0 {
			ke := keyExpiry.Add(time.Duration(i) * 24 * time.Hour)
			po.KeyExpiry = &ke
		}
		if p.endpoint != "" {
			po.Addrs = []string{p.endpoint}
		}
		if p.online {
			po.CurAddr = p.endpoint
			po.RxBytes = 50_000 + p.rxRate*elapsed
			po.TxBytes = 80_000 + p.txRate*elapsed
			po.LastWrite = now.Add(-5 * time.Second).UTC().Truncate(time.Second)
			po.LastHandshake = now.Add(-40 * time.Second).UTC().Truncate(time.Second)
		} else {
			po.LastSeen = st.Started.Add(-p.lastSeen)
		}
		out.Peer[nodeKey(p.name)] = po
		if po.ExitNode {
			out.ExitNodeStatus = &exitNodeOut{ID: po.ID, Online: p.online, TailscaleIPs: hostIPs(p.v4, p.v6)}
		}
	}
	return out
}

type dnsStatusOut struct {
	TailscaleDNS        bool
	CurrentTailnet      *dnsTailnetOut           `json:",omitzero"`
	Resolvers           []resolverOut            `json:",omitzero"`
	SplitDNSRoutes      map[string][]resolverOut `json:",omitzero"`
	SearchDomains       []string                 `json:",omitzero"`
	Nameservers         []string                 `json:",omitzero"`
	CertDomains         []string                 `json:",omitzero"`
	ExitNodeFilteredSet []string                 `json:",omitzero"`
	SystemDNS           *systemDNSOut            `json:",omitzero"`
	SystemDNSError      string                   `json:",omitempty"`
}

type dnsTailnetOut struct {
	MagicDNSEnabled bool
	MagicDNSSuffix  string `json:",omitempty"`
	SelfDNSName     string `json:",omitempty"`
}

type resolverOut struct {
	Addr string
}

type systemDNSOut struct {
	Nameservers   []string `json:",omitzero"`
	SearchDomains []string `json:",omitzero"`
}

// dnsStatusJSON은 dns status --json이다. 로그인하지 않았으면 테일넷 쪽 값이 없다.
func dnsStatusJSON(st *state) dnsStatusOut {
	out := dnsStatusOut{TailscaleDNS: st.flag("accept-dns")}
	if st.Backend == stateNeedsLogin || st.Backend == stateNoState {
		return out
	}
	out.CurrentTailnet = &dnsTailnetOut{MagicDNSEnabled: true, MagicDNSSuffix: magicDNS,
		SelfDNSName: dnsLabel(st.hostName()) + "." + magicDNS + "."}
	out.Resolvers = []resolverOut{{Addr: "192.0.2.53"}}
	out.SplitDNSRoutes = map[string][]resolverOut{"corp.example.": {{Addr: "192.168.50.53"}}}
	out.SearchDomains = []string{magicDNS + "."}
	out.Nameservers = []string{"100.100.100.100"}
	out.SystemDNS = &systemDNSOut{Nameservers: []string{"192.168.10.1"}, SearchDomains: []string{"lan"}}
	return out
}
