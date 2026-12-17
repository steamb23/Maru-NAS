package api

// 컨테이너 관리자의 이미지 보기(GET /api/addons/container-manager?view=images, image- 조작).

// ComposeImagesResponse는 GET /api/addons/container-manager?view=images의 응답이다. OMV는 이미지마다 레지스트리에
// 업데이트를 물어 목록이 오래 걸릴 수 있으므로, 받는 동안에는 그 전에 받은 목록과 Loading을 준다. image-list-local 조작도
// 레지스트리를 확인하지 않은 목록을 같은 모양으로 준다.
type ComposeImagesResponse struct {
	AddonSources `tstype:",extends"`
	// RuntimeStopped는 받은 목록이 비었고 Docker(compose 플러그인이 Podman을 쓰면 Podman) 서비스가 돌지 않는다는 뜻이다.
	// 이미지가 하나라도 있으면 확인하지 않으므로 false다.
	RuntimeStopped bool `json:"runtimeStopped"`
	// Images는 저장소, 태그 순서다. Loaded가 false면 빈 목록이다.
	Images []ComposeImage `json:"images"`
	// Loaded는 목록을 한 번이라도 받았는지다.
	Loaded bool `json:"loaded"`
	// Local은 Images가 docker에서 바로 읽은 로컬 목록인지다. 그러면 Loading은 업데이트 여부만 확인하는 중이라는 뜻이다. false면
	// OMV의 목록이고 업데이트 여부와 함께 받는다.
	Local bool `json:"local"`
	// Loading은 OMV에서 목록을 받는 중인지다. 받는 동안 화면은 Images(그 전 목록)를 보인다.
	Loading bool `json:"loading"`
	// LoadingSince는 지금 받기를 시작한 시각(RFC 3339)이다. Loading일 때만 있다.
	LoadingSince string `json:"loadingSince,omitempty"`
}

// ComposeImage는 이미지 하나다(OMV Compose.getImages의 한 행: 저장소:태그 하나). 태그 없는 이미지(<none>:<none>)는
// OMV가 한 행으로 합치므로 IDs가 여럿일 수 있다.
type ComposeImage struct {
	// Repository·Tag는 docker의 REPOSITORY·TAG다. 없으면 "<none>"이다.
	Repository string `json:"repository"`
	Tag        string `json:"tag"`
	// Ref는 태그가 있는 이미지의 "저장소:태그"다. 삭제·상세 정보의 대상이다. 태그가 없으면 비어 있고 IDs의 값으로 다룬다.
	Ref string `json:"ref,omitempty"`
	// PullRef는 다시 받을 참조다(저장소:태그, 또는 digest 하나로 고정한 저장소@digest). 받을 수 없으면 비어 있다.
	PullRef string `json:"pullRef,omitempty"`
	// IDs는 이미지 id(sha256:…)다.
	IDs []string `json:"ids"`
	// Digests는 저장소 digest(sha256:…)다. 레지스트리에서 받지 않은 이미지는 비어 있다.
	Digests []string `json:"digests"`
	// InUse는 컨테이너(정지한 것 포함)가 이 이미지를 쓰는지다. Projects는 그 컨테이너의 compose 프로젝트 이름이다
	// (프로젝트 밖의 컨테이너만 쓰면 InUse인데 비어 있다).
	InUse    bool     `json:"inUse"`
	Projects []string `json:"projects"`
	// Update는 레지스트리와 비교한 결과다. current 최신, available 업데이트 있음, na 확인하지 않음(태그 없음, 직접 빌드,
	// 확인 꺼짐), checking 확인하는 중(로컬 목록에서만), failed 확인 실패, timeout 시간 초과.
	Update string `json:"update" tstype:"'current' | 'available' | 'na' | 'checking' | 'failed' | 'timeout'"`
	// Size는 바이트다.
	Size int64 `json:"size"`
	// Created는 이미지를 만든 시각(RFC 3339)이다. 읽지 못하면 비어 있다.
	Created string `json:"created,omitempty"`
}

// ComposeImageDetail은 image-inspect 조작의 결과다(docker image inspect).
type ComposeImageDetail struct {
	// Parsed는 원문을 읽어 아래 칸을 채웠는지다. false면 Raw만 있다.
	Parsed      bool     `json:"parsed"`
	ID          string   `json:"id"`
	RepoTags    []string `json:"repoTags"`
	RepoDigests []string `json:"repoDigests"`
	// Created는 RFC 3339 시각이다. 없으면 비어 있다.
	Created string `json:"created,omitempty"`
	// Platform은 운영체제/아키텍처(/변형)다(linux/amd64 등).
	Platform string `json:"platform"`
	// Size는 바이트, Layers는 레이어 수다.
	Size   int64 `json:"size"`
	Layers int   `json:"layers"`
	// Entrypoint·Command는 실행할 명령과 인자를 공백으로 이은 것이다.
	Entrypoint string `json:"entrypoint"`
	Command    string `json:"command"`
	WorkingDir string `json:"workingDir"`
	User       string `json:"user"`
	// Ports는 이미지가 내보내는 포트("80/tcp")다. Volumes는 이미지가 정한 볼륨 경로다.
	Ports   []string          `json:"ports"`
	Volumes []string          `json:"volumes"`
	Env     []ComposeKeyValue `json:"env"`
	Labels  []ComposeKeyValue `json:"labels"`
	// Raw는 docker image inspect 원문(JSON)이다.
	Raw string `json:"raw"`
}

// ComposeImagePullInput은 image-pull 조작의 입력이다. Refs는 받을 이미지 참조(저장소[:태그][@digest])다.
type ComposeImagePullInput struct {
	Refs []string `json:"refs"`
}
