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
