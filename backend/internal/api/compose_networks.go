package api

// 컨테이너 관리자의 네트워크 보기(애드온 container-manager의 networks 구역). compose 플러그인 Networks 탭의 RPC를 쓴다.

// ComposeNetworksResponse는 GET /api/addons/container-manager?view=networks의 응답이다(docker network ls와 inspect).
type ComposeNetworksResponse struct {
	AddonSources `tstype:",extends"`
	// RuntimeStopped는 목록이 비었고 Docker(compose 플러그인이 Podman을 쓰면 Podman) 서비스가 돌지 않는다는 뜻이다.
	// Docker는 기본 네트워크(bridge, host, none)를 늘 두므로 목록이 빈 것은 Docker가 답하지 않은 것이다.
	RuntimeStopped bool `json:"runtimeStopped"`
	// Networks는 이름 순서다.
	Networks []ComposeNetwork `json:"networks"`
	// Containers는 지금 있는 모든 컨테이너다(이름 순서, 컨테이너 연결 대화상자의 고르기 목록). 컨테이너 목록을 받지
	// 못했으면 비어 있다.
	Containers []ComposeNetworkContainer `json:"containers"`
}

// ComposeNetwork는 docker 네트워크 하나다(Compose.getNetworks의 한 행).
type ComposeNetwork struct {
	Name   string `json:"name"`
	Driver string `json:"driver"`
	// Subnets·Gateways는 IPAM 설정의 서브넷·게이트웨이다(IPv4 다음 IPv6가 올 수 있다). 없으면 비어 있다.
	Subnets  []string `json:"subnets"`
	Gateways []string `json:"gateways"`
	// Parent는 macvlan·ipvlan의 상위 인터페이스, Mode는 그 모드다. 없으면 비어 있다.
	Parent string `json:"parent,omitempty"`
	Mode   string `json:"mode,omitempty"`
	// Builtin은 Docker가 늘 두는 기본 네트워크(bridge, host, none)인지다. 지울 수 없다.
	Builtin bool `json:"builtin"`
	// Members는 이 네트워크에 연결된 컨테이너다(정지된 컨테이너 포함, 이름 순서).
	Members []ComposeNetworkMember `json:"members"`
}

// ComposeNetworkMember는 네트워크에 연결된 컨테이너 하나다.
type ComposeNetworkMember struct {
	Name string `json:"name"`
	// IPAddress는 그 네트워크에서 받은 IPv4 주소다(실행 중일 때만). 없으면 비어 있다.
	IPAddress string `json:"ipAddress,omitempty"`
	// State는 컨테이너 목록의 상태다(ComposeContainerInfo.State). 목록에서 찾지 못하면 unknown이다.
	State string `json:"state" tstype:"'running' | 'paused' | 'restarting' | 'exited' | 'created' | 'dead' | 'removing' | 'unknown'"`
}

// ComposeNetworkContainer는 연결할 컨테이너를 고르는 목록의 한 항목이다.
type ComposeNetworkContainer struct {
	Name  string `json:"name"`
	State string `json:"state" tstype:"'running' | 'paused' | 'restarting' | 'exited' | 'created' | 'dead' | 'removing' | 'unknown'"`
	// Networks는 컨테이너가 붙은 네트워크 이름이다(host 네트워크면 host).
	Networks []string `json:"networks"`
}

// ComposeNetworkInterfacesResponse는 GET /api/addons/container-manager?view=networks&interfaces=1의 응답이다
// (macvlan·ipvlan의 상위 인터페이스로 고를 수 있는 장치, Compose.enumerateNetworkList).
type ComposeNetworkInterfacesResponse struct {
	// Interfaces는 장치 이름이다(이름 순서, lo 제외).
	Interfaces []string `json:"interfaces"`
}

// ComposeNetworkInput은 network-create 조작의 입력이다(새 네트워크의 이름은 조작 대상). 빈 문자열은 docker 기본값이다.
type ComposeNetworkInput struct {
	Driver string `json:"driver" tstype:"'bridge' | 'macvlan' | 'ipvlan'"`
	// Parent·Mode는 macvlan·ipvlan에서만 쓴다. Mode는 macvlan이면 bridge·private·vepa·passthru, ipvlan이면 l2·l3다.
	Parent string `json:"parent"`
	Mode   string `json:"mode"`
	// Internal은 bridge에서만 쓴다(바깥과 통하지 않는 네트워크).
	Internal bool `json:"internal"`
	// Subnet·Gateway·IPRange는 IPv4 IPAM 설정이다. Gateway·IPRange는 Subnet 안에 있어야 한다.
	Subnet  string `json:"subnet"`
	Gateway string `json:"gateway"`
	IPRange string `json:"ipRange"`
	// IPv6을 켜면 Subnet6·Gateway6을 줄 수 있다.
	IPv6     bool   `json:"ipv6"`
	Subnet6  string `json:"subnet6"`
	Gateway6 string `json:"gateway6"`
	// AuxAddresses는 "이름=IP"를 쉼표로 이은 보조 주소다. IP는 서브넷 안에 있어야 한다.
	AuxAddresses string `json:"auxAddresses"`
}

// ComposeNetworkConnectInput은 network-connect·network-disconnect 조작의 입력이다(네트워크 이름은 조작 대상).
type ComposeNetworkConnectInput struct {
	Container string `json:"container"`
	// IPAddress는 연결할 때 줄 고정 IPv4 주소다(선택, 네트워크의 서브넷 안). 끊을 때는 비워야 한다.
	IPAddress string `json:"ipAddress"`
}

// ComposeNetworkDetail은 상세 정보(network-inspect) 조작의 결과다(docker network inspect).
type ComposeNetworkDetail struct {
	// Parsed는 원문을 읽어 아래 칸을 채웠는지다. false면 Raw만 있다.
	Parsed bool   `json:"parsed"`
	ID     string `json:"id"`
	Name   string `json:"name"`
	Driver string `json:"driver"`
	Scope  string `json:"scope"`
	// Created는 RFC 3339 시각이다. 없으면 비어 있다.
	Created    string `json:"created,omitempty"`
	Internal   bool   `json:"internal"`
	Attachable bool   `json:"attachable"`
	IPv6       bool   `json:"ipv6"`
	// IPAM은 IPAM 설정이다(서브넷마다 하나).
	IPAM []ComposeNetworkIPAM `json:"ipam"`
	// Options는 드라이버 옵션(parent, macvlan_mode 등), Labels는 라벨이다(이름 순서).
	Options []ComposeKeyValue `json:"options"`
	Labels  []ComposeKeyValue `json:"labels"`
	// Endpoints는 실행 중인 컨테이너의 연결이다(이름 순서). 정지된 컨테이너는 없다.
	Endpoints []ComposeNetworkEndpoint `json:"endpoints"`
	Raw       string                   `json:"raw"`
}

// ComposeNetworkIPAM은 IPAM 설정 하나다.
type ComposeNetworkIPAM struct {
	Subnet  string `json:"subnet"`
	Gateway string `json:"gateway,omitempty"`
	IPRange string `json:"ipRange,omitempty"`
	// AuxAddresses는 보조 주소다(이름 순서).
	AuxAddresses []ComposeKeyValue `json:"auxAddresses"`
}

// ComposeNetworkEndpoint는 실행 중인 컨테이너 하나의 연결이다. 주소는 접두사 길이가 붙은 값(172.18.0.2/16)이다.
type ComposeNetworkEndpoint struct {
	Name        string `json:"name"`
	IPv4Address string `json:"ipv4Address,omitempty"`
	IPv6Address string `json:"ipv6Address,omitempty"`
	MacAddress  string `json:"macAddress,omitempty"`
}
