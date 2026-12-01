package api

// TailscaleData는 Tailscale 애드온의 현황이다(GET /api/addons/tailscale). maru 서비스 사용자로 tailscale CLI의 읽기
// 명령을 실행해 만든다. 로그인 주소(AuthURL)는 담지 않는다(연 사람의 테일넷에 이 기기가 붙는다).
//
// 위젯은 status만 받고, 창은 ?detail=1로 설정·DNS·serve·tailnet lock·호스트 정보(Prefs 이하)도 받는다.
type TailscaleData struct {
	AddonSources `tstype:",extends"`
	// Daemon은 tailscaled에 닿았는지다. stopped면 tailscaled가 멈췄거나 소켓이 없고, 나머지 값은 비어 있다.
	Daemon string `json:"daemon" tstype:"'running' | 'stopped'"`
	// BackendState는 tailscaled의 상태다(Running, Starting, Stopped, NeedsLogin, NeedsMachineAuth, NoState).
	BackendState string `json:"backendState"`
	// Version은 tailscaled 버전이다(빌드 꼬리표를 뺀 1.104.7 꼴).
	Version string `json:"version"`
	// LatestVersion은 제어 서버가 알려 준 새 버전이다. 최신이거나 모르면 비어 있다.
	LatestVersion string `json:"latestVersion,omitempty"`
	// ViaTailnet은 이 요청이 Tailscale 주소에서 왔는지다(연결을 끊는 작업의 경고에 쓴다). 요청마다 정한다.
	ViaTailnet bool `json:"viaTailnet"`
	// Self는 이 기기다. 로그인하지 않았으면 이름만 있다.
	Self *TailscaleDevice `json:"self,omitempty"`
	// ExitNodeApproved는 이 기기의 출구 노드 제공이 관리 콘솔에서 승인되었는지다.
	ExitNodeApproved bool `json:"exitNodeApproved"`
	// Tailnet은 로그인한 테일넷이다. 로그인하지 않았으면 nil이다.
	Tailnet *TailscaleTailnet `json:"tailnet,omitempty"`
	// Peers는 테일넷의 다른 기기다(이름순).
	Peers []TailscaleDevice `json:"peers"`
	// Health는 tailscaled의 건강 경고 문구다(영어, Tailscale이 정한 문구).
	Health []string `json:"health"`
	// Prefs 이하는 detail=1일 때만 담는다. 읽지 못한 항목은 nil이고 failedSources에 출처가 들어간다.
	Prefs *TailscalePrefs `json:"prefs,omitempty"`
	DNS   *TailscaleDNS   `json:"dns,omitempty"`
	Serve *TailscaleServe `json:"serve,omitempty"`
	Lock  *TailscaleLock  `json:"lock,omitempty"`
	Host  *TailscaleHost  `json:"host,omitempty"`
}

// TailscaleTailnet은 테일넷 정보다.
type TailscaleTailnet struct {
	// Name은 테일넷 이름이다(조직 도메인이나 로그인 이름).
	Name string `json:"name"`
	// MagicDNSSuffix는 기기 DNS 이름의 접미사다(끝의 점 없이).
	MagicDNSSuffix  string `json:"magicDnsSuffix"`
	MagicDNSEnabled bool   `json:"magicDnsEnabled"`
	// AdminConsole은 Tailscale의 관리 콘솔(login.tailscale.com)을 쓰는 테일넷인지다(접미사가 ts.net). Headscale 등
	// 다른 제어 서버면 false이고 화면이 관리 콘솔 링크를 숨긴다.
	AdminConsole bool `json:"adminConsole"`
}

// TailscaleDevice는 테일넷의 기기 하나다.
type TailscaleDevice struct {
	// ID는 제어 서버가 정한 안정된 기기 id다.
	ID string `json:"id"`
	// Name은 MagicDNS 이름의 첫 라벨이다(없으면 호스트 이름).
	Name     string `json:"name"`
	HostName string `json:"hostName"`
	// DNSName은 MagicDNS 이름이다(끝의 점 없이).
	DNSName string `json:"dnsName"`
	OS      string `json:"os"`
	// Addresses는 Tailscale 주소다(IPv4, IPv6).
	Addresses []string `json:"addresses"`
	Online    bool     `json:"online"`
	// Connection은 지금 연결 경로다. 오프라인이면 빈 값이다.
	Connection string `json:"connection" tstype:"'direct' | 'relay' | 'peer-relay' | 'idle' | ''"`
	// Relay는 홈 DERP 지역 코드다(예: tok).
	Relay string `json:"relay,omitempty"`
	// LastSeen은 오프라인 기기가 마지막으로 보인 시각이다(RFC 3339).
	LastSeen string `json:"lastSeen,omitempty"`
	// KeyExpiry는 노드 키가 만료되는 시각이다(RFC 3339). 만료가 꺼진 기기(태그 기기 등)는 비어 있다.
	KeyExpiry string `json:"keyExpiry,omitempty"`
	Expired   bool   `json:"expired,omitempty"`
	RxBytes   int64  `json:"rxBytes"`
	TxBytes   int64  `json:"txBytes"`
	// ExitNode는 이 기기가 지금 쓰는 출구 노드인지다(Peers만).
	ExitNode bool `json:"exitNode,omitempty"`
	// ExitNodeOption은 출구 노드로 쓸 수 있는지다(제공하고 승인됨).
	ExitNodeOption bool `json:"exitNodeOption,omitempty"`
	// Routes는 승인된 서브넷 경로다.
	Routes []string `json:"routes,omitempty"`
	Tags   []string `json:"tags,omitempty"`
	// Owner는 기기 주인의 로그인 이름이다. 태그 기기는 비어 있다.
	Owner string `json:"owner,omitempty"`
}

// TailscalePrefs는 이 기기의 설정이다(tailscale get --json). 이름은 TailscaleSettings와 같다.
type TailscalePrefs struct {
	Hostname          string   `json:"hostname"`
	AcceptDNS         bool     `json:"acceptDns"`
	AcceptRoutes      bool     `json:"acceptRoutes"`
	ShieldsUp         bool     `json:"shieldsUp"`
	AdvertiseRoutes   []string `json:"advertiseRoutes"`
	AdvertiseExitNode bool     `json:"advertiseExitNode"`
	// ExitNode는 쓰는 출구 노드의 Tailscale IP다(자동 선택이면 auto:any 꼴). 쓰지 않으면 비어 있다.
	ExitNode               string `json:"exitNode"`
	ExitNodeAllowLANAccess bool   `json:"exitNodeAllowLanAccess"`
	SSH                    bool   `json:"ssh"`
	AutoUpdate             bool   `json:"autoUpdate"`
	UpdateCheck            bool   `json:"updateCheck"`
	WebClient              bool   `json:"webClient"`
	SNATSubnetRoutes       bool   `json:"snatSubnetRoutes"`
	StatefulFiltering      bool   `json:"statefulFiltering"`
	// NetfilterMode와 Operator는 읽기만 한다(on, nodivert, off / 운영자 계정).
	NetfilterMode string `json:"netfilterMode"`
	Operator      string `json:"operator"`
}

// TailscaleSettings는 Tailscale 설정 적용 조작(apply)의 입력이다. 바꿀 항목만 담는다(나머지는 그대로). 백엔드가
// 검사한 뒤 권한 도우미의 tailscale.set 한 번으로 바꾼다.
type TailscaleSettings struct {
	Hostname     *string `json:"hostname,omitempty"`
	AcceptDNS    *bool   `json:"acceptDns,omitempty"`
	AcceptRoutes *bool   `json:"acceptRoutes,omitempty"`
	ShieldsUp    *bool   `json:"shieldsUp,omitempty"`
	// AdvertiseRoutes는 광고할 서브넷 경로 전체다(빈 목록이면 모두 거둔다).
	AdvertiseRoutes   *[]string `json:"advertiseRoutes,omitempty"`
	AdvertiseExitNode *bool     `json:"advertiseExitNode,omitempty"`
	// ExitNode는 쓸 출구 노드의 Tailscale IP다(지금 출구 노드로 쓸 수 있는 기기만). 빈 문자열이면 쓰지 않는다.
	ExitNode               *string `json:"exitNode,omitempty"`
	ExitNodeAllowLANAccess *bool   `json:"exitNodeAllowLanAccess,omitempty"`
	SSH                    *bool   `json:"ssh,omitempty"`
	AutoUpdate             *bool   `json:"autoUpdate,omitempty"`
	UpdateCheck            *bool   `json:"updateCheck,omitempty"`
	WebClient              *bool   `json:"webClient,omitempty"`
	SNATSubnetRoutes       *bool   `json:"snatSubnetRoutes,omitempty"`
	StatefulFiltering      *bool   `json:"statefulFiltering,omitempty"`
}

// TailscaleDNS는 Tailscale DNS 상태다(tailscale dns status --json).
type TailscaleDNS struct {
	MagicDNS bool `json:"magicDns"`
	// Resolvers는 테일넷 관리자가 정한 전역 이름 서버다.
	Resolvers []string `json:"resolvers"`
	// SplitDNS는 도메인별 이름 서버다.
	SplitDNS      []TailscaleSplitDNS `json:"splitDns"`
	SearchDomains []string            `json:"searchDomains"`
	// SystemNameservers는 Tailscale을 거치지 않을 때의 OS 이름 서버다. 모르면 비어 있다.
	SystemNameservers []string `json:"systemNameservers"`
}

// TailscaleSplitDNS는 도메인 하나의 이름 서버다.
type TailscaleSplitDNS struct {
	Domain    string   `json:"domain"`
	Resolvers []string `json:"resolvers"`
}

// TailscaleServe는 Tailscale Serve·Funnel로 공유 중인 서비스다(tailscale serve status --json). 바꾸지 않고 보이기만 한다.
type TailscaleServe struct {
	Entries []TailscaleServeEntry `json:"entries"`
}

// TailscaleServeEntry는 공유 중인 포트 하나다.
type TailscaleServeEntry struct {
	Port     int    `json:"port"`
	Protocol string `json:"protocol" tstype:"'https' | 'http' | 'tcp' | 'tls-terminated-tcp'"`
	// Funnel은 이 포트를 인터넷에 공개하는지다.
	Funnel bool `json:"funnel"`
}

// TailscaleLock은 tailnet lock 상태다(tailscale lock status --json).
type TailscaleLock struct {
	Enabled bool `json:"enabled"`
}

// TailscaleHost는 Tailscale과 관련된 이 NAS의 네트워크 정보다(/proc에서 읽음).
type TailscaleHost struct {
	// IPv4Forwarding·IPv6Forwarding은 커널의 IP 포워딩이 켜져 있는지다(서브넷 경로·출구 노드 제공에 필요). 읽지
	// 못하면 없다.
	IPv4Forwarding *bool `json:"ipv4Forwarding,omitempty"`
	IPv6Forwarding *bool `json:"ipv6Forwarding,omitempty"`
	// LAN은 이 NAS가 직접 붙어 있는 서브넷이다(서브넷 경로 제안과 받은 경로가 겹치는지 계산에 쓴다). 컨테이너 브리지와
	// Tailscale 인터페이스는 뺀다.
	LAN []TailscaleLAN `json:"lan"`
}

// TailscaleLAN은 인터페이스에 붙은 서브넷 하나다.
type TailscaleLAN struct {
	Interface string `json:"interface"`
	Subnet    string `json:"subnet"`
}

// TailscaleConnectResult는 연결 조작(connect)의 결과다. 로그인이 필요하면 로그인 주소를 담는다. 이 주소를 연 사람의
// 테일넷에 이 기기가 붙으므로 요청한 관리자에게만 주고 로그·알림에 남기지 않는다.
type TailscaleConnectResult struct {
	BackendState string `json:"backendState"`
	AuthURL      string `json:"authUrl,omitempty"`
}

// TailscalePingResult는 기기까지 ping 조작(ping)의 결과다.
type TailscalePingResult struct {
	Replies []TailscalePingReply `json:"replies"`
	// TimedOut은 답이 없었던 횟수다.
	TimedOut int `json:"timedOut"`
}

// TailscalePingReply는 답 하나다.
type TailscalePingReply struct {
	// Path는 답이 온 경로다. direct는 직접 연결, derp는 DERP 중계, peer-relay는 다른 기기를 거친 중계다.
	Path string `json:"path" tstype:"'direct' | 'derp' | 'peer-relay'"`
	// Via는 직접 연결의 상대 주소(IP:포트), DERP 지역 코드, 중계 기기 주소 중 하나다.
	Via       string  `json:"via"`
	LatencyMs float64 `json:"latencyMs"`
}
