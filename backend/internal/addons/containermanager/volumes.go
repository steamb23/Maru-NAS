package containermanager

import (
	"context"
	"fmt"
	"regexp"
	"slices"
	"time"

	"maru/backend/internal/addons"
	"maru/backend/internal/api"
)

// 볼륨 보기(사이드바의 볼륨 구역, 시안 V2). 목록은 Compose.getVolumes(docker volume ls에 docker system df의 크기와
// 볼륨을 마운트한 컨테이너를 붙인 것)다. 크기만 compose 설정의 볼륨 캐시 시간 동안 OMV가 파일에 두고, 목록과 쓰는
// 컨테이너는 부를 때마다 docker에 묻는다.
//
// 조작은 모두 관리자 전용이다.
//   - volume-create: Compose.setVolume(동기). 값은 OMV가 escapeshellarg로 감싸지만, Docker는 같은 이름이 있으면 새로
//     만들지 않고 성공으로 끝나므로 이미 있는 이름은 먼저 거절하고, 끝난 뒤 목록을 다시 받아 만들어졌는지 확인한다
//     (volumes_create.go)
//   - volume-remove·volume-inspect: Compose.doDockerVolumeCmd(백그라운드). command·name을 이스케이프하지 않고 셸 명령에
//     넣으므로 command는 고정값이고, 이름은 형식을 검사한 뒤 그 자리에서 새로 받은 목록에서 찾아 목록의 값을 보낸다
//   - volume-prune: Compose.doPrune{command: "volume prune"}(백그라운드, OMV가 --force를 붙인다). 대상은
//     pruneUnusedTarget뿐이다. Docker 23 이상은 쓰는 컨테이너가 없는 이름 없는 볼륨만 지운다
//
// docker가 삭제·정리를 하지 않았으면 dockerRejected(422 compose_rejected, Detail에 docker 출력)로 알린다. 상세 정보는 출력에
// 비밀번호가 있을 수 있어 OMV 문구를 감싸지 않는다.
//
// 새로 고침은 컨테이너 보기의 refresh(Compose.clearCacheFiles와 모든 목록 캐시 비우기)를 함께 쓴다.

// volumesSection은 사이드바의 볼륨 구역이다(sections.go). 조작 이름은 volume-로 시작한다.
var volumesSection = section{
	View: "volumes",
	// getVolumes는 파라미터로 셸 명령을 만들지 않는다(start·limit 등은 목록을 거르는 데만 쓴다).
	Read: []string{"Compose.getVolumes"},
	// setVolume은 볼륨을 만들고, doDockerVolumeCmd는 이름을 이스케이프하지 않고 셸 명령을 만든다(상세 정보도 쓰기로 둔다).
	Write: []string{"Compose.setVolume", "Compose.doDockerVolumeCmd", "Compose.doPrune", "Compose.clearCacheFiles"},
	Decls: []api.ActionDecl{
		{Name: "volume-create", Admin: true},
		{Name: "volume-remove", Admin: true, Confirm: true},
		{Name: "volume-inspect", Admin: true},
		{Name: "volume-prune", Admin: true, Confirm: true},
	},
	New: newVolumes,
}

const (
	// volumeTimeout은 볼륨 하나의 만들기·삭제를 기다리는 시간이다(목록을 새로 받는 시간을 포함한다).
	volumeTimeout = 2 * time.Minute
	// volumeInspectLimit은 docker volume inspect 출력의 상한이다.
	volumeInspectLimit = 256 << 10
)

// newVolumes는 볼륨 구역의 캐시와 구현이다. 목록은 사용자와 무관하므로 세션 사이에 cacheTTL 동안 함께 쓴다.
func newVolumes(env sectionEnv) sectionImpl {
	cache := addons.NewSharedCache[api.ComposeVolumesResponse](cacheTTL, fetchTimeout)
	return sectionImpl{
		Fetch: func(ctx context.Context, req addons.Request) (any, error) {
			return cache.Get(ctx, req.Refresh, func(ctx context.Context) (api.ComposeVolumesResponse, error) {
				return readVolumes(ctx, req.RPC)
			})
		},
		Actions: map[string]addons.Action{
			"volume-create":  {Timeout: volumeTimeout, Input: volumeInputLimit, Run: createVolume(env)},
			"volume-remove":  {Timeout: volumeTimeout, Run: removeVolume(env)},
			"volume-inspect": {Timeout: queryTimeout, Query: inspectVolume(env.Poll)},
			"volume-prune":   {Timeout: pruneTimeout, Query: pruneVolumes(env)},
		},
		Invalidate: cache.Invalidate,
	}
}

// volumeNamePattern은 조작 대상으로 받는 볼륨 이름 형식이다(docker의 이름 규칙 [a-zA-Z0-9][a-zA-Z0-9_.-]). '-'로 시작하는
// 값(옵션으로 읽힘), 공백·셸 특수문자를 막는다. Compose.doDockerVolumeCmd가 이름을 이스케이프하지 않고 셸 명령에 넣기
// 때문이다. 이 형식이 아닌 볼륨(다른 드라이버가 만든 이름)은 목록에는 보이지만 조작하지 않는다.
var volumeNamePattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,254}$`)

// ValidVolumeName은 name이 조작할 수 있는 볼륨 이름 형식인지다.
func ValidVolumeName(name string) bool { return volumeNamePattern.MatchString(name) }

// anonymousPattern은 이름 없이 만든 볼륨(docker가 붙인 64자리 16진수 이름)이다.
var anonymousPattern = regexp.MustCompile(`^[0-9a-f]{64}$`)

// readVolumes는 볼륨 목록이다(GET ?view=volumes). 목록이 비었으면 Docker가 도는지 본다(getVolumes는 docker가 돌지 않아도
// 빈 목록을 준다).
func readVolumes(ctx context.Context, rpc addons.RPCCaller) (api.ComposeVolumesResponse, error) {
	raw, err := rpc.Call(ctx, "Compose", "getVolumes", listParams)
	if err != nil {
		return api.ComposeVolumesResponse{}, err
	}
	res, err := ParseVolumes(raw)
	if err != nil {
		return api.ComposeVolumesResponse{}, err
	}
	if len(res.Volumes) == 0 {
		res.RuntimeStopped = runtimeStopped(ctx, rpc)
	}
	return res, nil
}

// findVolume은 name이 지금 목록에 있는 볼륨인지 확인하고 그 행을 돌려준다. 대상 확인에는 세션 사이 캐시가 아니라 OMV에
// 묻는다(getVolumes의 목록은 OMV도 캐시하지 않는다).
func findVolume(ctx context.Context, rpc addons.RPCCaller, name string) (api.ComposeVolume, error) {
	if !ValidVolumeName(name) {
		return api.ComposeVolume{}, addons.ErrInvalidTarget
	}
	list, err := listVolumes(ctx, rpc)
	if err != nil {
		return api.ComposeVolume{}, err
	}
	i := slices.IndexFunc(list, func(v api.ComposeVolume) bool { return v.Name == name })
	if i < 0 {
		return api.ComposeVolume{}, addons.ErrInvalidTarget
	}
	return list[i], nil
}

// listVolumes는 OMV에 새로 물은 볼륨 목록이다.
func listVolumes(ctx context.Context, rpc addons.RPCCaller) ([]api.ComposeVolume, error) {
	raw, err := rpc.Call(ctx, "Compose", "getVolumes", listParams)
	if err != nil {
		return nil, err
	}
	res, err := ParseVolumes(raw)
	if err != nil {
		return nil, err
	}
	return res.Volumes, nil
}

// afterVolumeChange는 볼륨을 바꾸는 조작이 끝난 뒤(실패해도) OMV와 maru의 목록 캐시를 비운다. 볼륨 크기는 OMV 캐시에
// 남고, 컨테이너 보기·프로젝트 목록도 함께 비운다(컨테이너가 쓰는 볼륨이 바뀐다).
func afterVolumeChange(ctx context.Context, rpc addons.RPCCaller, env sectionEnv) {
	clearOMVCache(ctx, rpc)
	env.InvalidateAll()
}

// removeVolume은 docker volume rm <이름>을 실행하는 조작이다.
//
// Compose.doDockerVolumeCmd는 파라미터를 검사하지 않고 "docker volume command name"을 이스케이프 없이 셸에서 실행한다.
// 그래서 command는 고정값이고, 이름은 형식을 검사한 뒤 지금 목록에서 찾은 행의 이름을 보낸다. 쓰는 컨테이너가 있으면
// (정지된 컨테이너 포함) docker가 거절하며, 그때는 compose_rejected(Detail에 docker 출력)다. 서버 백그라운드 작업
// (compose 명령, 시스템 업데이트)이 도는 동안에는 거절한다.
func removeVolume(env sectionEnv) func(context.Context, addons.ActionRequest) error {
	return func(ctx context.Context, req addons.ActionRequest) error {
		if req.Jobs != nil && req.Jobs.Busy() {
			return errJobBusy
		}
		v, err := findVolume(ctx, req.RPC, req.Target)
		if err != nil {
			return err
		}
		defer afterVolumeChange(ctx, req.RPC, env)
		var filename string
		params := map[string]string{"command": "rm", "name": v.Name}
		if err := addons.CallInto(ctx, req.RPC, "Compose", "doDockerVolumeCmd", params, &filename); err != nil {
			return err
		}
		if err := addons.WaitBg(ctx, req.RPC, filename, env.Poll); err != nil {
			return volumeRejected(err)
		}
		return nil
	}
}

// volumeRejected는 docker가 하지 않은 삭제·정리를 화면이 docker 출력을 보일 수 있는 오류(compose_rejected)로 바꾼다.
// 명령 줄(rm은 볼륨 이름, prune은 고정값)은 dockerOutput이 뗀다. OMV가 거절한 것이 아니면(세션 만료, 시간 초과) 오류
// 그대로다.
func volumeRejected(err error) error {
	if !omvRefused(err) {
		return err
	}
	return dockerRejected("docker did not run the volume command", dockerOutput(omvMessage(err)))
}

// inspectVolume은 볼륨 하나의 상세 정보다(docker volume inspect). 드라이버 옵션에 CIFS 비밀번호가 들어 있을 수 있으므로
// password= 값을 가린 뒤 돌려주고, 출력은 기록·캐시하지 않는다.
func inspectVolume(poll time.Duration) queryFunc {
	return func(ctx context.Context, req addons.ActionRequest) (any, error) {
		v, err := findVolume(ctx, req.RPC, req.Target)
		if err != nil {
			return nil, err
		}
		var filename string
		params := map[string]string{"command": "inspect", "name": v.Name}
		if err := addons.CallInto(ctx, req.RPC, "Compose", "doDockerVolumeCmd", params, &filename); err != nil {
			return nil, err
		}
		text, cut, err := addons.ReadBg(ctx, req.RPC, filename, poll, volumeInspectLimit)
		if err != nil {
			if omvRefused(err) {
				// 실패한 docker 명령의 출력은 OMV 문구에만 있고 기록되므로 감싸지 않는다(비밀번호가 들어 있을 수 있다).
				return nil, fmt.Errorf("%w: docker volume inspect failed", addons.ErrActionFailed)
			}
			return nil, err
		}
		return ParseVolumeInspect(text, cut), nil
	}
}

// pruneVolumes는 쓰는 컨테이너가 없는 볼륨을 지운다(Compose.doPrune의 volume prune, docker volume prune --force).
// Docker 23 이상은 이름 없는 볼륨만 지운다. command는 OMV가 스키마(rpc.compose.doprune)의 정해진 값으로만 받는다.
// 대상은 pruneUnusedTarget뿐이다. 서버 백그라운드 작업이 도는 동안에는 거절한다.
func pruneVolumes(env sectionEnv) queryFunc {
	return func(ctx context.Context, req addons.ActionRequest) (any, error) {
		if req.Target != pruneUnusedTarget {
			return nil, addons.ErrInvalidTarget
		}
		if req.Jobs != nil && req.Jobs.Busy() {
			return nil, errJobBusy
		}
		defer afterVolumeChange(ctx, req.RPC, env)
		var filename string
		if err := addons.CallInto(ctx, req.RPC, "Compose", "doPrune", map[string]string{"command": "volume prune"}, &filename); err != nil {
			return nil, err
		}
		text, cut, err := addons.ReadBg(ctx, req.RPC, filename, env.Poll, outputLimit)
		if err != nil {
			return nil, volumeRejected(err)
		}
		return plainOutput(text, cut), nil
	}
}
