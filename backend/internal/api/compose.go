package api

// 컨테이너 관리자(애드온 container-manager). openmediavault-compose 플러그인의 Files 탭(compose 파일)을 다룬다.

// ComposeProjectsResponse는 GET /api/addons/container-manager의 응답이다(프로젝트 목록).
type ComposeProjectsResponse struct {
	AddonSources `tstype:",extends"`
	// Configured는 compose 플러그인 설정에 파일을 둘 공유 폴더가 정해져 있는지다. false면 OMV가 목록을 주지 않으므로
	// Projects는 비어 있다(OMV 워크벤치의 compose 설정에서 정한다).
	Configured bool `json:"configured"`
	// LinkHost는 포트 링크에 쓸 호스트다. OMV가 워크벤치의 포트 링크에 쓰는 값(compose 설정의 URL 호스트 이름, 없으면
	// NAS의 FQDN)이며 TCP 포트가 하나도 없으면 비어 있다.
	LinkHost string `json:"linkHost,omitempty"`
	// Projects는 이름 순서다.
	Projects []ComposeProject `json:"projects"`
}

// ComposeProject는 compose 파일(프로젝트) 하나다(Compose.getFileList의 한 행).
type ComposeProject struct {
	UUID        string `json:"uuid"`
	Name        string `json:"name"`
	Description string `json:"description"`
	// States는 컨테이너 상태의 묶음이다(실행 중, 멈춤, 내려감 순서). 컨테이너가 하나도 없으면 down이고, 모든 컨테이너가
	// 선택 컨테이너(openmediavault.compose.optional 라벨)면 비어 있다.
	States []string `json:"states" tstype:"('up' | 'stopped' | 'down')[]"`
	// Containers는 선택 컨테이너를 뺀 컨테이너다(docker compose ps 순서).
	Containers []ComposeContainer `json:"containers"`
	// Ports는 컨테이너들이 여는 포트다. 같은 포트·프로토콜을 여러 주소에 열면 한 항목으로 묶는다.
	Ports []ComposePort `json:"ports"`
	// FileDate는 compose 파일의 수정 시각(RFC 3339)이다. 파일이 아직 없으면 비어 있다.
	FileDate string `json:"fileDate,omitempty"`
	// Build는 파일에 build: 가 있는지다(빌드 명령을 보일지).
	Build bool `json:"build"`
}

// ComposeContainer는 프로젝트의 컨테이너 하나다.
type ComposeContainer struct {
	// Service는 compose 서비스 이름이다. 크기를 늘린 서비스는 같은 이름이 여러 번 나온다.
	Service string `json:"service"`
	Image   string `json:"image"`
	// Status는 docker compose ps의 STATUS 문구 원문이다(Up 3 days, Exited (0) 2 hours ago 등, 영어).
	Status string `json:"status"`
}

// ComposePort는 컨테이너가 여는 포트 하나다.
type ComposePort struct {
	// Published는 호스트에 연 포트다. 내보내기만 하고 열지 않은 포트(expose)는 0이다.
	Published int `json:"published"`
	// Target은 컨테이너 안의 포트다.
	Target   int    `json:"target"`
	Protocol string `json:"protocol"`
	// Addresses는 포트를 연 호스트 주소다(0.0.0.0, ::, 127.0.0.1 등). 모르면 비어 있다.
	Addresses []string `json:"addresses"`
	// Count는 포트 범위(8000-8010)의 포트 수다. 포트 하나면 0이다(컨테이너 보기만 채운다).
	Count int `json:"count,omitempty"`
}

// ComposeFileResponse는 GET /api/addons/container-manager?file=<uuid>의 응답이다(compose 파일 하나의 내용).
// 환경 변수 파일에 비밀번호 같은 값이 들어 있을 수 있으므로 서버는 캐시·기록하지 않는다.
type ComposeFileResponse struct {
	AddonSources `tstype:",extends"`
	UUID         string `json:"uuid"`
	Name         string `json:"name"`
	Description  string `json:"description"`
	// Body는 compose 파일, Env는 환경 변수 파일, Override는 compose.override.yml이다(OMV 설정 DB의 원본).
	Body     string `json:"body"`
	Env      string `json:"env"`
	Override string `json:"override"`
}

// ComposeGlobalEnvResponse는 GET /api/addons/container-manager?view=global-env의 응답이다(모든 프로젝트가 함께 쓰는
// global.env).
type ComposeGlobalEnvResponse struct {
	AddonSources `tstype:",extends"`
	// Enabled는 compose 명령에 global.env를 함께 넘기는지다.
	Enabled bool   `json:"enabled"`
	Body    string `json:"body"`
}

// ComposeFileInput은 compose 파일 저장(save)·만들기(create) 조작의 입력(ActionRequest.Input)이다. 이름은 만들 때만 받고,
// 저장할 때는 OMV에 있는 이름을 그대로 쓴다(이름이 바뀌면 OMV가 새 폴더에 쓰고 돌던 스택은 남는다).
type ComposeFileInput struct {
	Name        string `json:"name,omitempty"`
	Description string `json:"description"`
	Body        string `json:"body"`
	Env         string `json:"env"`
	Override    string `json:"override"`
}

// ComposeGlobalEnvInput은 global.env 저장(global-env-save) 조작의 입력이다.
type ComposeGlobalEnvInput struct {
	Enabled bool   `json:"enabled"`
	Body    string `json:"body"`
}

// ComposeCommandInput은 compose 명령 조작(up, down, pull 등)의 입력이다. 고른 프로젝트를 이 순서대로 실행한다.
type ComposeCommandInput struct {
	UUIDs []string `json:"uuids"`
}

// ComposeJobStarted는 compose 명령 조작의 결과다. 진행·출력은 /api/jobs/{jobId}로 본다.
type ComposeJobStarted struct {
	JobID string `json:"jobId"`
}

// ComposeCreated는 만들기(create) 조작의 결과다.
type ComposeCreated struct {
	UUID string `json:"uuid"`
}

// ComposeOutput은 결과를 바로 읽는 조작(파일 검사 check, 컨테이너 목록 ps, 로그 logs)의 결과다. 출력에는 환경 변수 값이
// 들어 있을 수 있으므로 서버는 기록하지 않고 그대로 돌려준다.
type ComposeOutput struct {
	// OK는 명령이 0으로 끝났는지다.
	OK bool `json:"ok"`
	// ExitCode는 실패한 명령의 종료 코드다(OK면 없다).
	ExitCode *int   `json:"exitCode,omitempty"`
	Output   string `json:"output"`
	// Truncated는 출력이 상한을 넘어 뒤를 버렸는지다.
	Truncated bool `json:"truncated"`
}

// ComposeContainersResponse는 GET /api/addons/container-manager?view=containers의 응답이다(컨테이너 보기). OMV
// compose 프로젝트 밖에서 만든 컨테이너(docker run 등)도 들어 있다.
type ComposeContainersResponse struct {
	AddonSources `tstype:",extends"`
	// RuntimeStopped는 목록이 비었고 Docker(compose 플러그인이 Podman을 쓰면 Podman) 서비스가 돌지 않는다는 뜻이다.
	// 컨테이너가 하나라도 있으면 확인하지 않으므로 false다.
	RuntimeStopped bool `json:"runtimeStopped"`
	// LinkHost는 포트 링크에 쓸 호스트다(ComposeProjectsResponse.LinkHost와 같다).
	LinkHost string `json:"linkHost,omitempty"`
	// Containers는 이름 순서다.
	Containers []ComposeContainerInfo `json:"containers"`
}

// ComposeContainerInfo는 컨테이너 하나다(Compose.getContainerList의 한 행에 getServicesList의 프로젝트·서비스를 더함).
type ComposeContainerInfo struct {
	// ID는 컨테이너 id 전체다.
	ID    string `json:"id"`
	Name  string `json:"name"`
	Image string `json:"image"`
	// State는 docker가 준 상태다(docker container ls의 State).
	State string `json:"state" tstype:"'running' | 'paused' | 'restarting' | 'exited' | 'created' | 'dead' | 'removing' | 'unknown'"`
	// Health는 헬스체크 결과다(Status 문구에서 읽음). 헬스체크가 없으면 없다.
	Health string `json:"health,omitempty" tstype:"'healthy' | 'unhealthy' | 'starting'"`
	// Status는 docker가 준 상태 문구 원문이다(Up 3 days (healthy) 등, 영어).
	Status string `json:"status"`
	// Project·Service는 OMV compose 프로젝트의 컨테이너일 때만 있다. Project는 compose 프로젝트 이름(OMV compose 파일
	// 이름)이다.
	Project string `json:"project,omitempty"`
	Service string `json:"service,omitempty"`
	// Ports는 컨테이너가 여는 포트다(ComposeProject.Ports와 같은 방식으로 묶는다).
	Ports []ComposePort `json:"ports"`
	// Networks는 컨테이너가 붙은 네트워크 이름이다(host 네트워크면 host).
	Networks []string `json:"networks"`
}

// ComposeContainerStatsResponse는 GET /api/addons/container-manager?view=container-stats의 응답이다(docker stats
// --no-stream). 실행 중인 컨테이너만 들어 있다. OMV가 compose 설정의 캐시 시간(기본 60초) 동안 같은 값을 준다.
type ComposeContainerStatsResponse struct {
	AddonSources `tstype:",extends"`
	Stats        []ComposeContainerStats `json:"stats"`
}

// ComposeContainerStats는 컨테이너 하나의 자원 사용량이다. 바이트 값은 docker가 준 단위 값을 OMV가 바꾼 것이라 근삿값이다.
type ComposeContainerStats struct {
	Name string `json:"name"`
	// CPU는 CPU 사용률(%)이다. 코어 여럿을 쓰면 100을 넘는다.
	CPU         float64 `json:"cpu"`
	MemoryUsed  int64   `json:"memoryUsed"`
	MemoryLimit int64   `json:"memoryLimit"`
	// NetIn·NetOut·BlockIn·BlockOut은 컨테이너가 시작한 뒤의 누적 값이다.
	NetIn    int64 `json:"netIn"`
	NetOut   int64 `json:"netOut"`
	BlockIn  int64 `json:"blockIn"`
	BlockOut int64 `json:"blockOut"`
	PIDs     int   `json:"pids"`
}

// ComposeContainerDetail은 상세 정보(container-inspect) 조작의 결과다(docker inspect). 환경 변수 값이 들어 있으므로 서버는
// 기록·캐시하지 않는다.
type ComposeContainerDetail struct {
	// Parsed는 원문을 읽어 아래 칸을 채웠는지다. false면 Raw만 있다.
	Parsed  bool   `json:"parsed"`
	ID      string `json:"id"`
	Name    string `json:"name"`
	Image   string `json:"image"`
	ImageID string `json:"imageId"`
	// Created·StartedAt·FinishedAt은 RFC 3339 시각이다. 없거나 아직 아니면 비어 있다.
	Created    string `json:"created,omitempty"`
	StartedAt  string `json:"startedAt,omitempty"`
	FinishedAt string `json:"finishedAt,omitempty"`
	State      string `json:"state"`
	Health     string `json:"health,omitempty"`
	ExitCode   int    `json:"exitCode"`
	// RestartCount는 docker가 재시작 정책으로 다시 시작한 횟수다.
	RestartCount  int    `json:"restartCount"`
	RestartPolicy string `json:"restartPolicy"`
	// Command는 실행한 명령과 인자를 공백으로 이은 것이다.
	Command  string               `json:"command"`
	Ports    []ComposePort        `json:"ports"`
	Mounts   []ComposeMount       `json:"mounts"`
	Networks []ComposeNetworkLink `json:"networks"`
	Env      []ComposeKeyValue    `json:"env"`
	Labels   []ComposeKeyValue    `json:"labels"`
	// Raw는 docker inspect 원문(JSON)이다.
	Raw string `json:"raw"`
}

// ComposeMount는 컨테이너의 마운트 하나다(docker inspect의 Mounts).
type ComposeMount struct {
	// Type은 bind, volume, tmpfs 등이다.
	Type string `json:"type"`
	// Source는 호스트 경로다. 이름 있는 볼륨이면 Name도 있다.
	Source      string `json:"source"`
	Name        string `json:"name,omitempty"`
	Destination string `json:"destination"`
	ReadOnly    bool   `json:"readOnly"`
}

// ComposeNetworkLink는 컨테이너가 붙은 네트워크 하나다.
type ComposeNetworkLink struct {
	Name string `json:"name"`
	// IPAddress·IPv6Address는 그 네트워크에서 받은 주소다. 없으면 비어 있다(host 네트워크 등).
	IPAddress   string `json:"ipAddress,omitempty"`
	IPv6Address string `json:"ipv6Address,omitempty"`
}

// ComposeKeyValue는 환경 변수·라벨 하나다.
type ComposeKeyValue struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}
