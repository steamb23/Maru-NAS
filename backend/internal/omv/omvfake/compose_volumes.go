package omvfake

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"regexp"
	"slices"
	"strings"
)

// 볼륨 보기 RPC(engined/rpc/compose.inc, openmediavault-compose 8.2.7). 모두 관리자 전용이다.
//
//   - Compose.getVolumes (파라미터 검사 없음, start·limit·sortfield 등으로 거르기만 함): {total, data}. 볼륨마다 name·size·
//     mountpoint·driver·containers. size는 docker system df의 크기(바이트)이고 재지 못한 볼륨(NFS·CIFS)은 null이다.
//     containers는 지금 있는 컨테이너(정지된 것 포함) 중 그 볼륨을 마운트한 것의 이름을 ", "로 잇는다
//   - Compose.setVolume {name, driver, advanced, mounttype, device, mountoptions, driveropts, labels} (동기): 값마다
//     escapeshellarg로 감싼 docker volume create를 실행한다. 같은 이름이 있으면 docker처럼 아무것도 바꾸지 않고 성공이다.
//     docker가 실패하면(형식이 틀린 이름, 이름이 fail-로 시작) 명령줄이 든 ExecException 문구로 500이다. SetVolumeFaults의
//     CreateNoop이면 성공을 돌려주고 아무것도 만들지 않는다. 결과는 docker 출력의 줄 배열이다
//   - Compose.doDockerVolumeCmd {command, name}: 실제 OMV처럼 파라미터를 검사하지 않고 "docker volume <command> <name>"을
//     흉내 낸 백그라운드 작업을 시작한다. rm은 쓰는 컨테이너가 있으면(정지된 컨테이너 포함) 실패하고, inspect는 JSON을
//     준다. 없는 볼륨, 모르는 명령은 작업이 실패한다
//   - Compose.doPrune {command: "volume prune"}: Docker 23 이상처럼 쓰는 컨테이너가 없는 이름 없는(64자리 16진수) 볼륨만 지운다
//
// 볼륨을 쓰는 컨테이너는 이름으로 적어 두고 그때 있는 컨테이너(containersNow)만 보인다. 컨테이너를 지우면 그 볼륨은 쓰지
// 않는 볼륨이 된다.

// fakeVolume은 가짜 Docker 볼륨 하나다.
type fakeVolume struct {
	Name, Driver string
	// Size는 docker system df의 크기다. nil이면 재지 못한 볼륨이다.
	Size    *int64
	Options map[string]string
	Labels  map[string]string
	Created string
	// Users는 이 볼륨을 마운트한 컨테이너 이름이다. 그중 지금 있는 컨테이너만 쓰는 컨테이너로 보인다.
	Users []string
}

// VolumeFaults는 가짜 볼륨 RPC의 오동작이다(테스트).
type VolumeFaults struct {
	// CreateNoop이면 setVolume이 성공을 돌려주지만 볼륨을 만들지 않는다.
	CreateNoop bool
}

// fakeVolumes는 컨테이너 관리자 볼륨 보기의 가짜 상태다. Server.volumes에 둔다. s.mu를 쥔 채로 읽고 쓴다.
type fakeVolumes struct {
	list   []fakeVolume
	faults VolumeFaults
}

// fakeVolumeCreated는 가짜 볼륨의 만든 시각이다.
const fakeVolumeCreated = "2026-11-20T09:00:00+09:00"

// anonymousVolume은 seed에서 만든 64자리 가짜 이름 없는 볼륨 이름이다.
func anonymousVolume(seed string) string {
	h := sha256.Sum256([]byte("fake-volume:" + seed))
	return hex.EncodeToString(h[:])
}

func sizeOf(n int64) *int64 { return &n }

// composeVolume은 compose 프로젝트의 볼륨이다(docker compose가 붙이는 이름과 라벨).
func composeVolume(project, volume string, size int64, users ...string) fakeVolume {
	return fakeVolume{
		Name: project + "_" + volume, Driver: "local", Size: sizeOf(size), Created: fakeVolumeCreated, Users: users,
		Labels: map[string]string{
			"com.docker.compose.project": project,
			"com.docker.compose.version": "2.30.0",
			"com.docker.compose.volume":  volume,
		},
	}
}

// defaultVolumes는 가짜 볼륨의 기본 목록이다. 프로젝트(media, cloud, dns, builder)와 프로젝트 밖 컨테이너(web, backup)가
// 쓰는 볼륨, 쓰지 않는 이름 있는·이름 없는 볼륨, 크기를 모르는 NFS·CIFS 볼륨(CIFS는 가짜 비밀번호를 옵션에 둔다)이 있다.
func defaultVolumes() []fakeVolume {
	return []fakeVolume{
		composeVolume("media", "config", 340<<20, "media-media-1"),
		composeVolume("cloud", "data", 2254857830, "cloud-app-1"),
		composeVolume("cloud", "db", 512<<20, "cloud-db-1"),
		composeVolume("dns", "config", 12<<10, "dns-dns-1"),
		composeVolume("builder", "cache", 1288490188),
		{Name: "old-photos", Driver: "local", Size: sizeOf(96 << 20), Created: fakeVolumeCreated},
		{
			Name: "music-nfs", Driver: "local", Created: fakeVolumeCreated, Users: []string{"media-media-1"},
			Options: map[string]string{"type": "nfs", "device": ":/export/music", "o": "addr=192.0.2.10,rw,nfsvers=4.1"},
		},
		{
			Name: "backup-cifs", Driver: "local", Created: fakeVolumeCreated, Users: []string{"backup"},
			Options: map[string]string{
				"type": "cifs", "device": "//192.0.2.20/backup",
				"o": "addr=192.0.2.20,username=fake-user,password=fake-password-not-real,vers=3.0",
			},
		},
		{Name: anonymousVolume("web"), Driver: "local", Size: sizeOf(24 << 10), Created: fakeVolumeCreated, Users: []string{"web"}},
		{Name: anonymousVolume("orphan-1"), Driver: "local", Size: sizeOf(1932735283), Created: fakeVolumeCreated},
		{Name: anonymousVolume("orphan-2"), Driver: "local", Size: sizeOf(0), Created: fakeVolumeCreated},
	}
}

// initVolumes는 New가 부르는 볼륨 보기의 기본 상태다.
func (s *Server) initVolumes() {
	s.volumes = fakeVolumes{list: defaultVolumes()}
}

// SetVolumeFaults는 가짜 볼륨 RPC의 오동작을 바꾼다.
func (s *Server) SetVolumeFaults(f VolumeFaults) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.volumes.faults = f
}

// VolumeNames는 지금 있는 가짜 볼륨의 이름이다(테스트).
func (s *Server) VolumeNames() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	names := make([]string, 0, len(s.volumes.list))
	for _, v := range s.volumes.list {
		names = append(names, v.Name)
	}
	return names
}

// VolumeOptions는 가짜 볼륨의 드라이버 옵션이다(테스트가 만든 볼륨의 옵션을 확인할 때 쓴다).
func (s *Server) VolumeOptions(name string) map[string]string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if v, ok := s.findVolume(name); ok {
		return maps.Clone(v.Options)
	}
	return nil
}

// findVolume은 이름이 name인 볼륨이다. s.mu를 쥔 채로 부른다.
func (s *Server) findVolume(name string) (fakeVolume, bool) {
	i := slices.IndexFunc(s.volumes.list, func(v fakeVolume) bool { return v.Name == name })
	if i < 0 {
		return fakeVolume{}, false
	}
	return s.volumes.list[i], true
}

// volumeUsers는 볼륨을 쓰는 지금 있는 컨테이너다. s.mu를 쥔 채로 부른다.
func (s *Server) volumeUsers(v fakeVolume) []string {
	var out []string
	for _, c := range s.containersNow() {
		if slices.Contains(v.Users, c.Name) {
			out = append(out, c.Name)
		}
	}
	return out
}

// handleVolumes는 compose 플러그인의 볼륨 RPC를 처리한다. 모르는 메서드면 ok가 false다. s.mu를 쥔 채로 부른다.
// doPrune·clearCacheFiles는 컨테이너 보기(containers.go)가 처리하고 볼륨 정리는 pruneVolumes로 돌아온다.
func (s *Server) handleVolumes(sess *session, method string, params json.RawMessage) (any, *rpcError, bool) {
	switch method {
	case "getVolumes", "setVolume", "doDockerVolumeCmd":
	default:
		return nil, nil, false
	}
	if !sess.admin {
		return nil, errStatus(http.StatusForbidden, "Invalid context role."), true
	}
	switch method {
	case "getVolumes":
		data := []map[string]any{}
		for _, v := range s.volumes.list {
			var size any
			if v.Size != nil {
				size = *v.Size
			}
			data = append(data, map[string]any{
				"name": v.Name, "size": size, "mountpoint": "/var/lib/docker/volumes/" + v.Name + "/_data",
				"driver": v.Driver, "containers": strings.Join(s.volumeUsers(v), ", "),
			})
		}
		return map[string]any{"total": len(data), "data": data}, nil, true
	case "setVolume":
		res, rerr := s.setVolume(params)
		return res, rerr, true
	case "doDockerVolumeCmd":
		return s.volumeCommand(params), nil, true
	}
	return nil, nil, false
}

// dockerVolumeName은 docker local 드라이버의 볼륨 이름 규칙이다.
var dockerVolumeName = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]+$`)

// shellArg는 PHP escapeshellarg다.
func shellArg(s string) string { return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'" }

// setVolume은 compose.inc의 setVolume을 흉내 낸다. s.mu를 쥔 채로 부른다.
func (s *Server) setVolume(params json.RawMessage) (any, *rpcError) {
	var p struct {
		Name         string `json:"name"`
		Driver       string `json:"driver"`
		Advanced     bool   `json:"advanced"`
		MountType    string `json:"mounttype"`
		Device       string `json:"device"`
		MountOptions string `json:"mountoptions"`
		DriverOpts   string `json:"driveropts"`
		Labels       string `json:"labels"`
	}
	if json.Unmarshal(params, &p) != nil {
		return nil, errStatus(http.StatusInternalServerError, "Invalid RPC parameters.")
	}
	driver := p.Driver
	if driver == "" {
		driver = "local"
	}
	args := []string{"docker", "volume", "create", "--driver " + shellArg(driver)}
	opts := map[string]string{}
	if p.Advanced && p.MountType != "" && p.MountType != "none" {
		args = append(args, "--opt "+shellArg("type="+p.MountType))
		opts["type"] = p.MountType
		if p.Device != "" {
			args = append(args, "--opt "+shellArg("device="+p.Device))
			opts["device"] = p.Device
		}
		if p.MountOptions != "" {
			args = append(args, "--opt "+shellArg("o="+p.MountOptions))
			opts["o"] = p.MountOptions
		}
	}
	args = append(args, shellArg(p.Name), "2>&1")
	fail := func(msg string) *rpcError {
		return errStatus(http.StatusInternalServerError,
			fmt.Sprintf("Failed to execute command 'export LC_ALL=C.UTF-8; %s' with exit code '1': %s", strings.Join(args, " "), msg))
	}
	switch {
	case !dockerVolumeName.MatchString(p.Name):
		return nil, fail(fmt.Sprintf(`Error response from daemon: create %s: %q includes invalid characters for a local volume name, only "[a-zA-Z0-9][a-zA-Z0-9_.-]" are allowed. If you intended to pass a host directory, use absolute path`, p.Name, p.Name))
	case strings.HasPrefix(p.Name, "fail-"):
		return nil, fail("Error response from daemon: create " + p.Name + ": mkdir /var/lib/docker/volumes/" + p.Name + ": no space left on device")
	}
	if _, ok := s.findVolume(p.Name); ok || s.volumes.faults.CreateNoop {
		return []string{p.Name}, nil
	}
	v := fakeVolume{Name: p.Name, Driver: driver, Created: fakeVolumeCreated}
	if len(opts) > 0 {
		v.Options = opts
	} else {
		v.Size = sizeOf(0)
	}
	s.volumes.list = append(slices.Clone(s.volumes.list), v)
	slices.SortFunc(s.volumes.list, func(a, b fakeVolume) int { return strings.Compare(a.Name, b.Name) })
	return []string{p.Name}, nil
}

// removeVolume은 볼륨 하나를 지운다. s.mu를 쥔 채로 부른다.
func (s *Server) removeVolume(name string) {
	s.volumes.list = slices.DeleteFunc(slices.Clone(s.volumes.list), func(v fakeVolume) bool { return v.Name == name })
}

// volumeCommand는 doDockerVolumeCmd의 백그라운드 작업을 등록한다. s.mu를 쥔 채로 부른다.
func (s *Server) volumeCommand(params json.RawMessage) string {
	var p struct {
		Command string `json:"command"`
		Name    string `json:"name"`
	}
	json.Unmarshal(params, &p)
	fail := func(msg string) string {
		// 백그라운드 작업의 실패는 종료 코드 없는 ExecException 문구다(compose.inc의 execBgProc 안).
		return s.startBg("Failed to execute command 'export LC_ALL=C.UTF-8; docker volume "+p.Command+" "+p.Name+" 2>&1': Error response from daemon: "+msg, nil)
	}
	v, ok := s.findVolume(p.Name)
	if !ok {
		return fail("get " + p.Name + ": no such volume")
	}
	switch p.Command {
	case "rm":
		if users := s.volumeUsers(v); len(users) > 0 {
			ids := make([]string, 0, len(users))
			for _, u := range users {
				ids = append(ids, containerID(u))
			}
			return fail("remove " + p.Name + ": volume is in use - [" + strings.Join(ids, ", ") + "]")
		}
		return s.startJob(&bgJob{chunks: []string{p.Name + "\n"}, polls: s.bgPolls, onDone: func() { s.removeVolume(p.Name) }})
	case "inspect":
		return s.startJob(&bgJob{chunks: []string{volumeInspect(v)}, polls: s.bgPolls})
	}
	return fail("unknown command")
}

// volumeInspect는 docker volume inspect의 합성 출력이다(항목 하나의 JSON 배열, 실제처럼 들여 쓴다).
func volumeInspect(v fakeVolume) string {
	doc := map[string]any{
		"CreatedAt":  v.Created,
		"Driver":     v.Driver,
		"Labels":     v.Labels,
		"Mountpoint": "/var/lib/docker/volumes/" + v.Name + "/_data",
		"Name":       v.Name,
		"Options":    v.Options,
		"Scope":      "local",
	}
	b, _ := json.MarshalIndent([]any{doc}, "", "    ")
	return string(b) + "\n"
}

// pruneVolumes는 Compose.doPrune의 볼륨 명령(volume prune)을 처리한다. 처리했으면 백그라운드 작업과 true를 돌려준다.
// containers.go의 prune이 부른다. s.mu를 쥔 채로 부른다. Docker 23 이상처럼 이름 없는 볼륨만 지운다.
func (s *Server) pruneVolumes(command string) (*bgJob, bool) {
	if command != "volume prune" {
		return nil, false
	}
	var gone []fakeVolume
	var space int64
	for _, v := range s.volumes.list {
		if len(v.Name) == 64 && strings.Trim(v.Name, "0123456789abcdef") == "" && len(s.volumeUsers(v)) == 0 {
			gone = append(gone, v)
			if v.Size != nil {
				space += *v.Size
			}
		}
	}
	chunks := []string{}
	if len(gone) > 0 {
		chunks = append(chunks, "Deleted Volumes:\n")
		for _, v := range gone {
			chunks = append(chunks, v.Name+"\n")
		}
		chunks = append(chunks, "\n")
	}
	chunks = append(chunks, "Total reclaimed space: "+decimalSize(float64(space))+"\n")
	return &bgJob{chunks: chunks, polls: s.bgPolls, onDone: func() {
		for _, v := range gone {
			s.removeVolume(v.Name)
		}
	}}, true
}
