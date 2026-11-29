// Package containermanager는 컨테이너 관리자 애드온이다. openmediavault-compose 플러그인(omv-extras)의 Files 탭이 하는
// 일을 대시보드에서 한다: compose 파일 목록과 내용 읽기, 저장·만들기·지우기, 파일에서 다시 읽기, global.env 편집,
// compose 명령(up, down, pull, restart 등)을 서버 백그라운드 작업(internal/jobs의 compose 종류)으로 실행하기,
// 파일 검사·컨테이너 목록·로그 읽기. 컨테이너 보기(containers.go)는 모든 컨테이너의 목록·CPU·메모리와 컨테이너 하나의
// 시작·정지·다시 시작·일시 정지·재개·삭제, 로그, 상세 정보(docker inspect), 정지된 컨테이너 모두 지우기를 한다.
//
// 모든 것을 compose 플러그인의 RPC로 하며 Docker·Podman 소켓이나 compose 폴더의 파일을 직접 읽거나 쓰지 않는다
// (OMV가 설정 DB를 기준으로 파일을 다시 만든다). 이미지·네트워크·볼륨 보기는 구역마다 파일 하나(images.go,
// networks.go, volumes.go)에 두고 sections.go의 표가 manifest·목록 읽기·조작에 모은다.
package containermanager

import (
	"context"
	"errors"
	"net/http"
	"regexp"
	"slices"
	"time"

	"maru/backend/internal/addons"
	"maru/backend/internal/api"
	"maru/backend/internal/omv"
)

// ID는 컨테이너 관리자 애드온의 id다. 서버 백그라운드 작업의 compose 종류(jobs.Kinds)가 이 애드온의 허용 목록으로
// OMV를 부른다.
const ID = "container-manager"

// Source는 provider 이름이다.
const Source = "omv-compose"

const composePlugin = "openmediavault-compose"

// Manifest는 컨테이너 관리자의 선언이다. compose 플러그인의 Files 탭 RPC는 모두 관리자 전용이므로 애드온도 관리자 전용이다.
var Manifest = api.Manifest{
	ID:    ID,
	Title: "apps.containerManager",
	Icon:  "docker",
	Views: api.AddonViews{
		// 크기는 브라우저 실측으로 정한다. 내용을 바꾸면 다시 잰다.
		Window: &api.WindowView{
			DefaultSize: api.Size{Width: 980, Height: 640},
			MinSize:     &api.Size{Width: 560, Height: 380},
		},
	},
	Requires: api.Requirements{Admin: true, Plugins: []string{composePlugin}},
	RPC: api.RPCMethods{
		// Compose.get은 목록을 받지 못했을 때 공유 폴더가 정해져 있는지만 본다(응답의 다른 값은 쓰지 않는다).
		// Exec.getOutput·isRunning은 결과를 바로 읽는 조작과 compose 작업 감시자(omvjob)가 부른다. Config.isDirty와
		// Config.applyChangesBg는 지우기·전역 환경 변수 저장이 남긴 적용 대기를 배포한다(files.go의 applyCompose).
		// getContainerList·getServicesList·getStats는 컨테이너 보기, Services.getStatus는 목록이 비었을 때 Docker가 도는지 본다.
		// 이미지·네트워크·볼륨 구역의 메서드는 구역이 스스로 선언한다(sections.go).
		Read: slices.Concat([]string{
			"Compose.get", "Compose.getFileList", "Compose.getFile", "Compose.getGlobalEnv", "Config.isDirty", "Exec.getOutput", "Exec.isRunning",
			"Compose.getContainerList", "Compose.getServicesList", "Compose.getStats", "Services.getStatus",
		}, sectionMethods(func(s section) []string { return s.Read })),
		// doCommand·doCommandList·doContainerCommand는 파라미터로 셸 명령을 만든다. 데이터만 읽는 검사·목록·로그·상세 정보도
		// 쓰기로 선언해 조작으로만 부른다. clearCacheFiles는 목록 캐시 파일을 지운다.
		Write: slices.Concat([]string{
			"Compose.doCommand", "Compose.doCommandList", "Compose.setFile", "Compose.deleteFile", "Compose.importChanges", "Compose.setGlobalEnv", "Config.applyChangesBg",
			"Compose.doContainerCommand", "Compose.doPrune", "Compose.clearCacheFiles",
		}, sectionMethods(func(s section) []string { return s.Write })),
	},
	Actions: manifestActions(),
}

// 목록은 OMV가 프로젝트마다 docker compose ps를 실행해 만들므로 탭·창마다 부르지 않게 cacheTTL 동안 세션 사이에 함께 쓴다
// (컨테이너 목록·통계도 같다).
// 파일 내용과 global.env는 비밀 값이 들어 있을 수 있어 캐시하지 않는다.
const (
	cacheTTL     = 5 * time.Second
	fetchTimeout = time.Minute
)

type provider struct{}

func (provider) Name() string { return Source }
func (provider) Requires() api.Requirements {
	return api.Requirements{Admin: true, Plugins: []string{composePlugin}}
}

// New는 컨테이너 관리자 애드온을 반환한다. 부를 때마다 새 캐시를 만든다.
func New() addons.Addon { return NewPoll(addons.BgPollInterval) }

// NewPoll은 결과를 바로 읽는 조작(검사, 목록, 로그)이 OMV 백그라운드 작업을 poll마다 묻는 애드온이다(테스트가 줄인다).
func NewPoll(poll time.Duration) addons.Addon {
	cache := addons.NewSharedCache[api.ComposeProjectsResponse](cacheTTL, fetchTimeout)
	views := newContainerViews()
	// 구역의 조작이 모든 목록 캐시를 비울 수 있게 함수로 넘긴다(구역 구현은 아래에서 만든다).
	var more sectionSet
	views.more = func() { more.invalidateAll() }
	more = newSections(sectionEnv{Poll: poll, InvalidateAll: func() {
		views.invalidate()
		cache.Invalidate()
	}})
	return addons.Addon{
		Manifest:  Manifest,
		Providers: []addons.Provider{provider{}},
		Fetch: func(ctx context.Context, req addons.Request) (any, error) {
			switch {
			case req.Query.Has("file"):
				return readFile(ctx, req.RPC, req.Query.Get("file"))
			case req.Query.Get("view") == "global-env":
				return readGlobalEnv(ctx, req.RPC)
			case req.Query.Get("view") == "containers":
				return views.list.Get(ctx, req.Refresh, func(ctx context.Context) (api.ComposeContainersResponse, error) {
					return readContainers(ctx, req.RPC)
				})
			case req.Query.Get("view") == "container-stats":
				return views.stats.Get(ctx, req.Refresh, func(ctx context.Context) (api.ComposeContainerStatsResponse, error) {
					return readStats(ctx, req.RPC)
				})
			case more.fetch[req.Query.Get("view")] != nil:
				return more.fetch[req.Query.Get("view")](ctx, req)
			}
			return cache.Get(ctx, req.Refresh, func(ctx context.Context) (api.ComposeProjectsResponse, error) {
				return readList(ctx, req.RPC)
			})
		},
		Actions: actions(cache, views, more, poll),
	}
}

// listParams는 Compose.getFileList의 파라미터다(rpc.common.getlist: start·limit 필수). 정렬은 maru가 한다.
var listParams = map[string]any{"start": 0, "limit": nil}

// readList는 프로젝트 목록이다. OMV는 compose 설정에 공유 폴더가 없으면 목록 대신 예외를 던지므로, 그때는 설정을 읽어
// 정해지지 않은 것이 맞으면 빈 목록과 Configured false로 답한다.
func readList(ctx context.Context, rpc addons.RPCCaller) (api.ComposeProjectsResponse, error) {
	raw, err := rpc.Call(ctx, "Compose", "getFileList", listParams)
	if err != nil {
		if !omvRefused(err) {
			return api.ComposeProjectsResponse{}, err
		}
		var settings struct {
			SharedFolderRef string `json:"sharedfolderref"`
		}
		if serr := addons.CallInto(ctx, rpc, "Compose", "get", nil, &settings); serr == nil && settings.SharedFolderRef == "" {
			return api.ComposeProjectsResponse{
				AddonSources: api.AddonSources{Sources: []string{Source}},
				Projects:     []api.ComposeProject{},
			}, nil
		}
		return api.ComposeProjectsResponse{}, err
	}
	return ParseFileList(raw)
}

// uuidPattern은 OMV 설정 객체의 uuid 형식이다(소문자 16진수).
var uuidPattern = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

// newObjectUUID는 OMV가 새 설정 객체로 읽는 uuid다(OMV_CONFIGOBJECT_NEW_UUID). 대상으로 받지 않는다.
const newObjectUUID = "fa4b1c66-ef79-11e5-87a0-0002b3a176b4"

// validUUID는 s가 이미 있는 compose 파일을 가리킬 수 있는 uuid 형식인지다.
func validUUID(s string) bool { return uuidPattern.MatchString(s) && s != newObjectUUID }

// omvRefused는 err가 OMV가 RPC를 처리하다 던진 예외인지다(설정 검사 실패, 없는 객체 등). 세션 만료(401)·권한(403)·
// 없는 서비스(404)와 연결 실패는 서버가 따로 처리하므로 아니다.
func omvRefused(err error) bool {
	var oe *omv.Error
	if !errors.As(err, &oe) || !oe.FromRPC() {
		return false
	}
	switch oe.HTTPStatus {
	case http.StatusUnauthorized, http.StatusForbidden, http.StatusNotFound:
		return false
	}
	return true
}

// omvMessage는 OMV 예외의 문구다. omvRefused가 true일 때만 부른다.
func omvMessage(err error) string {
	var oe *omv.Error
	if errors.As(err, &oe) {
		return oe.Message
	}
	return ""
}
