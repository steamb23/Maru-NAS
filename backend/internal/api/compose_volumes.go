package api

// 컨테이너 관리자(애드온 container-manager)의 볼륨 보기. compose 플러그인 Volumes 탭의 RPC(Compose.getVolumes,
// setVolume, doDockerVolumeCmd, doPrune의 volume prune)를 다룬다.

// ComposeVolumesResponse는 GET /api/addons/container-manager?view=volumes의 응답이다(Compose.getVolumes).
type ComposeVolumesResponse struct {
	AddonSources `tstype:",extends"`
	// RuntimeStopped는 목록이 비었고 Docker(compose 플러그인이 Podman을 쓰면 Podman) 서비스가 돌지 않는다는 뜻이다.
	// 볼륨이 하나라도 있으면 확인하지 않으므로 false다.
	RuntimeStopped bool `json:"runtimeStopped"`
	// Volumes는 이름 순서다.
	Volumes []ComposeVolume `json:"volumes"`
}

// ComposeVolume은 Docker 볼륨 하나다(Compose.getVolumes의 한 행).
type ComposeVolume struct {
	Name   string `json:"name"`
	Driver string `json:"driver"`
	// Mountpoint는 호스트에서 볼륨 데이터가 있는 경로다.
	Mountpoint string `json:"mountpoint"`
	// Size는 바이트 크기다(docker system df). Docker가 재지 못한 볼륨(마운트하지 않은 NFS·CIFS 볼륨 등)이면 없다.
	// OMV가 compose 설정의 볼륨 캐시 시간 동안 같은 값을 주므로 지금 크기와 다를 수 있다.
	Size *int64 `json:"size,omitempty"`
	// Containers는 이 볼륨을 마운트한 컨테이너 이름이다(정지된 컨테이너 포함). 비어 있으면 쓰는 컨테이너가 없다.
	Containers []string `json:"containers"`
	// Anonymous는 이름이 64자리 16진수인지다(이름 없이 만든 볼륨, docker volume prune이 지우는 대상).
	Anonymous bool `json:"anonymous"`
}

// ComposeVolumeDetail은 상세 정보(volume-inspect) 조작의 결과다(docker volume inspect). 드라이버 옵션의 password= 값은
// 서버가 가린 뒤 보낸다(원문 포함).
type ComposeVolumeDetail struct {
	// Parsed는 원문을 읽어 아래 칸을 채웠는지다. false면 Raw만 있다.
	Parsed     bool   `json:"parsed"`
	Name       string `json:"name"`
	Driver     string `json:"driver"`
	Mountpoint string `json:"mountpoint"`
	// Scope는 local 또는 global이다.
	Scope string `json:"scope"`
	// Created는 만든 시각(RFC 3339)이다. 없으면 비어 있다.
	Created string `json:"created,omitempty"`
	// Options는 드라이버 옵션(type, device, o 등)이다. 이름 순서다.
	Options []ComposeKeyValue `json:"options"`
	// Labels는 이름 순서다.
	Labels []ComposeKeyValue `json:"labels"`
	// Raw는 docker volume inspect 원문(JSON)이다.
	Raw string `json:"raw"`
}

// ComposeVolumeInput은 새 볼륨(volume-create) 조작의 입력이다. 볼륨 이름은 조작의 대상(target)으로 보낸다. 드라이버는
// 늘 local이다. Remote가 비어 있으면 원격 공유 칸은 쓰지 않는다.
type ComposeVolumeInput struct {
	// Remote는 연결할 원격 공유의 종류다(nfs, cifs). 비어 있으면 로컬 저장소에 만든다.
	Remote string `json:"remote" tstype:"'' | 'nfs' | 'cifs'"`
	// Server는 원격 공유 서버의 IP 주소나 호스트 이름이다.
	Server string `json:"server"`
	// Path는 NFS 서버가 내보낸 경로다(/로 시작).
	Path string `json:"path"`
	// Share는 CIFS(SMB) 공유 이름이다.
	Share string `json:"share"`
	// Username·Password는 CIFS 계정이다. 비밀번호는 볼륨 옵션에 평문으로 남는다. 서버는 기록하지 않는다.
	Username string `json:"username"`
	Password string `json:"password"`
	// Options는 더 넘길 마운트 옵션이다(쉼표로 나눈 이름 또는 이름=값).
	Options string `json:"options"`
}
