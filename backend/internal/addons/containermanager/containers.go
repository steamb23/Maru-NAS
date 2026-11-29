package containermanager

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"maru/backend/internal/addons"
	"maru/backend/internal/addons/containers"
	"maru/backend/internal/api"
	"maru/backend/internal/omv"
)

// 컨테이너 보기(시안 K1). 목록은 Compose.getContainerList(docker container ls --all)에 Compose.getServicesList(프로젝트마다
// docker compose ps)의 프로젝트·서비스를 이름으로 붙여 만든다. getContainerList에는 컨테이너가 어느 프로젝트 것인지가
// 없기 때문이다. CPU·메모리는 Compose.getStats(docker stats --no-stream)로 따로 준다(느리고 실행 중인 컨테이너만 있다).
//
// compose 플러그인은 목록·통계를 compose 설정의 캐시 시간(기본 60초) 동안 파일에 두고 같은 값을 준다. compose 명령
// (doCommand)은 컨테이너 목록 캐시를 지우지 않으므로, 상태를 바꾸는 조작과 새로 고침(refresh)이 Compose.clearCacheFiles로
// 모두 지운다.

// containerCommand는 컨테이너 하나에 실행하는 docker 명령이다. Name은 조작 이름이고 프론트의 표
// (src/addons/container-manager/containers.ts의 CONTAINER_COMMANDS)와 같아야 한다.
type containerCommand struct {
	Name string
	// Docker는 Compose.doContainerCommand의 command다(고정값).
	Docker  string
	Confirm bool
}

// containerCommands는 컨테이너 명령 표다. 삭제(rm)는 -f 없이 보내므로 docker가 실행 중인 컨테이너를 지우지 않는다.
var containerCommands = []containerCommand{
	{Name: "container-start", Docker: "start"},
	{Name: "container-stop", Docker: "stop", Confirm: true},
	{Name: "container-restart", Docker: "restart", Confirm: true},
	{Name: "container-pause", Docker: "pause"},
	{Name: "container-unpause", Docker: "unpause"},
	{Name: "container-remove", Docker: "rm", Confirm: true},
}

const (
	// containerTimeout은 컨테이너 명령 하나를 기다리는 시간이다. docker stop은 종료 유예 시간(기본 10초, compose의
	// stop_grace_period로 늘릴 수 있음)만큼 걸린다.
	containerTimeout = 2 * time.Minute
	// pruneTimeout은 정지된 컨테이너 모두 지우기를 기다리는 시간이다.
	pruneTimeout = 5 * time.Minute
	// inspectLimit은 docker inspect 출력의 상한이다.
	inspectLimit = 1 << 20
	// containerLogsArgs는 컨테이너 로그의 docker logs 인자다(마지막 logsTail줄, 시각 포함).
	containerLogsArgs = "--timestamps --tail 500"
)

// containerViews는 컨테이너 보기의 캐시다. 목록·통계는 사용자와 무관하므로 세션 사이에 cacheTTL 동안 함께 쓴다.
// live는 실시간 CPU·메모리(container-stats-live)이고 liveTTL 동안만 함께 쓴다.
type containerViews struct {
	list  *addons.SharedCache[api.ComposeContainersResponse]
	stats *addons.SharedCache[api.ComposeContainerStatsResponse]
	live  *addons.SharedCache[api.ComposeContainerStatsResponse]
	// more는 이미지·네트워크·볼륨 구역의 캐시를 비운다(sections.go). 컨테이너 조작·정리·새로 고침은 그 목록(사용 여부,
	// 연결된 컨테이너)도 바꾸므로 함께 비운다. 없으면 nil이다.
	more func()
}

func newContainerViews() containerViews {
	return containerViews{
		list:  addons.NewSharedCache[api.ComposeContainersResponse](cacheTTL, fetchTimeout),
		stats: addons.NewSharedCache[api.ComposeContainerStatsResponse](cacheTTL, fetchTimeout),
		live:  addons.NewSharedCache[api.ComposeContainerStatsResponse](liveTTL, liveTimeout),
	}
}

func (v containerViews) invalidate() {
	v.list.Invalidate()
	v.stats.Invalidate()
	v.live.Invalidate()
	if v.more != nil {
		v.more()
	}
}

// containerNamePattern은 docker 컨테이너 이름 형식이다([a-zA-Z0-9][a-zA-Z0-9_.-]). '-'로 시작하는 값(옵션으로 읽힘),
// 공백·셸 특수문자를 막는다. Compose.doContainerCommand가 이름을 이스케이프하지 않고 셸 명령에 넣기 때문이다.
var containerNamePattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$`)

// ValidContainerName은 name이 docker 컨테이너 이름 형식인지다.
func ValidContainerName(name string) bool { return containerNamePattern.MatchString(name) }

// readContainers는 컨테이너 목록이다(GET ?view=containers). 프로젝트·서비스를 읽지 못하면 그 칸만 비우고 출처 실패로 알린다.
func readContainers(ctx context.Context, rpc addons.RPCCaller) (api.ComposeContainersResponse, error) {
	raw, err := rpc.Call(ctx, "Compose", "getContainerList", listParams)
	if err != nil {
		return api.ComposeContainersResponse{}, err
	}
	services, svcErr := rpc.Call(ctx, "Compose", "getServicesList", listParams)
	res, err := ParseContainerList(raw, services)
	if err != nil {
		return api.ComposeContainersResponse{}, err
	}
	if svcErr != nil && !noComposeFolder(ctx, rpc, svcErr) {
		log.Printf("container-manager: compose services: %v", svcErr)
		res.FailedSources = []string{SourceServices}
	}
	if len(res.Containers) == 0 {
		res.RuntimeStopped = runtimeStopped(ctx, rpc)
	}
	return res, nil
}

// noComposeFolder는 err가 compose 설정에 공유 폴더가 없어서 생긴 거절인지다. 그때는 프로젝트가 없으므로 실패가 아니다.
// OMV 문구는 번역될 수 있어 설정을 읽어 확인한다(readList와 같다).
func noComposeFolder(ctx context.Context, rpc addons.RPCCaller, err error) bool {
	if !omvRefused(err) {
		return false
	}
	var settings struct {
		SharedFolderRef string `json:"sharedfolderref"`
	}
	return addons.CallInto(ctx, rpc, "Compose", "get", nil, &settings) == nil && settings.SharedFolderRef == ""
}

// SourceServices는 컨테이너 목록의 프로젝트·서비스 출처다(Compose.getServicesList). 읽지 못하면 failedSources에 담는다.
const SourceServices = "omv-compose-services"

// runtimeStopped는 compose 플러그인의 서비스(Docker 또는 Podman)가 돌지 않는지다. Compose.getContainerList는 docker가
// 돌지 않아도 오류 없이 빈 목록을 주므로 목록이 비었을 때만 Services.getStatus로 확인한다. 모르면 false다.
func runtimeStopped(ctx context.Context, rpc addons.RPCCaller) bool {
	var res struct {
		Data []struct {
			Name    string `json:"name"`
			Running bool   `json:"running"`
		} `json:"data"`
	}
	if err := addons.CallInto(ctx, rpc, "Services", "getStatus", nil, &res); err != nil {
		log.Printf("container-manager: service status: %v", err)
		return false
	}
	for _, s := range res.Data {
		if s.Name == "Docker" || s.Name == "Podman" {
			return !s.Running
		}
	}
	return false
}

// flexStrings는 문자열 하나(쉼표로 이은 값)나 문자열 배열로 오는 칸이다. docker는 문자열, podman은 배열을 준다.
type flexStrings []string

func (f *flexStrings) UnmarshalJSON(b []byte) error {
	var list []string
	if json.Unmarshal(b, &list) == nil {
		*f = list
		return nil
	}
	var s string
	if json.Unmarshal(b, &s) == nil {
		*f = nil
		for _, part := range strings.Split(s, ",") {
			if part = strings.TrimSpace(part); part != "" {
				*f = append(*f, part)
			}
		}
		return nil
	}
	// 모르는 모양(null, 숫자)은 비운다.
	*f = nil
	return nil
}

// first는 첫 값이다.
func (f flexStrings) first() string {
	if len(f) == 0 {
		return ""
	}
	return f[0]
}

// containerListRow는 Compose.getContainerList의 data 한 행이다(compose.inc 8.2). ports는 줄마다 "<br/>"로 이었고
// 호스트에 연 TCP 포트는 워크벤치 링크(<a href=…>)로 감싸여 있다. execurl(cterm 플러그인의 터미널 링크, HMAC이 들어
// 있다)·mounts·command·created·running은 읽지 않는다(목록이 세션 사이 캐시에 남지 않게).
type containerListRow struct {
	ID       string      `json:"id"`
	Name     flexStrings `json:"name"`
	Image    string      `json:"image"`
	State    string      `json:"state"`
	Status   string      `json:"status"`
	Ports    string      `json:"ports"`
	Networks flexStrings `json:"network"`
}

// serviceRow는 Compose.getServicesList의 data 한 행이다(프로젝트마다 docker compose ps --all의 컨테이너).
type serviceRow struct {
	Name    string `json:"name"`
	Project string `json:"project"`
	Service string `json:"service"`
}

// knownStates는 docker container ls의 State 값이다.
var knownStates = []string{"running", "paused", "restarting", "exited", "created", "dead", "removing"}

// ParseContainerList는 Compose.getContainerList 응답({total, data})에 Compose.getServicesList 응답의 프로젝트·서비스를
// 이름으로 붙인다. services가 비었거나 읽지 못하면 프로젝트 없이 준다. 컨테이너는 이름 순서다.
func ParseContainerList(raw, services json.RawMessage) (api.ComposeContainersResponse, error) {
	var list struct {
		Data []containerListRow `json:"data"`
	}
	if err := json.Unmarshal(raw, &list); err != nil {
		return api.ComposeContainersResponse{}, fmt.Errorf("compose container list: %w", err)
	}
	owner := map[string]serviceRow{}
	if len(services) > 0 {
		var svc struct {
			Data []serviceRow `json:"data"`
		}
		if json.Unmarshal(services, &svc) == nil {
			for _, s := range svc.Data {
				if s.Name != "" && s.Project != "" {
					owner[s.Name] = s
				}
			}
		}
	}
	res := api.ComposeContainersResponse{
		AddonSources: api.AddonSources{Sources: []string{Source}},
		Containers:   make([]api.ComposeContainerInfo, 0, len(list.Data)),
	}
	for _, r := range list.Data {
		name := strings.TrimPrefix(r.Name.first(), "/")
		if name == "" {
			continue
		}
		if res.LinkHost == "" {
			res.LinkHost = linkHost(r.Ports)
		}
		state := strings.ToLower(strings.TrimSpace(r.State))
		parsedState, health := containers.ParseStatus(r.Status)
		if !slices.Contains(knownStates, state) {
			state = parsedState
		}
		c := api.ComposeContainerInfo{
			ID:       r.ID,
			Name:     name,
			Image:    r.Image,
			State:    state,
			Health:   health,
			Status:   strings.TrimSpace(r.Status),
			Ports:    ParseContainerPorts(r.Ports),
			Networks: []string(r.Networks),
		}
		if c.Networks == nil {
			c.Networks = []string{}
		}
		if s, ok := owner[name]; ok {
			c.Project, c.Service = s.Project, s.Service
		}
		res.Containers = append(res.Containers, c)
	}
	slices.SortFunc(res.Containers, func(a, b api.ComposeContainerInfo) int { return strings.Compare(a.Name, b.Name) })
	return res, nil
}

// containerPortPattern은 태그를 뺀 getContainerList 포트 줄이다(docker container ls의 Ports를 OMV가 쉼표로 나누고
// ":::"를 ":"로 바꾼 것): [주소:]게시 포트[-끝]->대상 포트[-끝]/프로토콜, 또는 열지 않은 포트 대상 포트[-끝]/프로토콜.
var containerPortPattern = regexp.MustCompile(`^(?:(?:(.*):)?([0-9]+)(?:-([0-9]+))?->)?([0-9]+)(?:-([0-9]+))?/([a-z]+)$`)

// ParseContainerPorts는 getContainerList의 ports 값을 읽는다. 같은 포트를 여러 주소(IPv4, IPv6)에 연 줄은 한 항목으로
// 묶고, 읽을 수 없는 줄은 버린다. 순서는 처음 나온 순서다.
func ParseContainerPorts(s string) []api.ComposePort {
	out := []api.ComposePort{}
	for _, line := range splitLines(s) {
		m := containerPortPattern.FindStringSubmatch(strings.TrimSpace(tagPattern.ReplaceAllString(line, "")))
		if m == nil {
			continue
		}
		target, err := strconv.Atoi(m[4])
		if err != nil {
			continue
		}
		p := api.ComposePort{Target: target, Protocol: m[6], Addresses: []string{}}
		if m[2] != "" {
			p.Published, _ = strconv.Atoi(m[2])
		}
		// 범위(8000-8010)는 대상 포트의 끝으로 포트 수를 센다.
		if end, err := strconv.Atoi(m[5]); err == nil && end > target {
			p.Count = end - target + 1
		}
		addPort(&out, p, portAddress(m[1], m[2] != ""))
	}
	return out
}

// portAddress는 포트를 연 호스트 주소다. OMV가 ":::"를 ":"로 바꾸므로 빈 주소는 IPv6 전체(::)다. 대괄호는 뗀다.
func portAddress(addr string, published bool) string {
	if !published {
		return ""
	}
	addr = strings.TrimSuffix(strings.TrimPrefix(addr, "["), "]")
	if addr == "" {
		return "::"
	}
	return addr
}

// addPort는 p를 out에 더한다. 같은 포트·프로토콜·범위가 있으면 주소만 더한다.
func addPort(out *[]api.ComposePort, p api.ComposePort, addr string) {
	i := slices.IndexFunc(*out, func(q api.ComposePort) bool {
		return q.Published == p.Published && q.Target == p.Target && q.Protocol == p.Protocol && q.Count == p.Count
	})
	if i < 0 {
		*out = append(*out, p)
		i = len(*out) - 1
	}
	if addr != "" && !slices.Contains((*out)[i].Addresses, addr) {
		(*out)[i].Addresses = append((*out)[i].Addresses, addr)
	}
}

// statsRow는 Compose.getStats의 data 한 행이다(compose.inc의 getStats가 docker stats 값을 바이트·%로 바꾼 것).
type statsRow struct {
	Name     string  `json:"name"`
	CPU      float64 `json:"cpu"`
	MemUse   float64 `json:"memuse"`
	MemLim   float64 `json:"memlim"`
	NetIn    float64 `json:"netin"`
	NetOut   float64 `json:"netout"`
	BlockIn  float64 `json:"blockin"`
	BlockOut float64 `json:"blockout"`
	PIDs     float64 `json:"pids"`
}

// ParseStats는 Compose.getStats 응답({total, data})을 읽는다. 이름 순서다.
func ParseStats(raw json.RawMessage) (api.ComposeContainerStatsResponse, error) {
	var list struct {
		Data []statsRow `json:"data"`
	}
	if err := json.Unmarshal(raw, &list); err != nil {
		return api.ComposeContainerStatsResponse{}, fmt.Errorf("compose stats: %w", err)
	}
	res := api.ComposeContainerStatsResponse{
		AddonSources: api.AddonSources{Sources: []string{Source}},
		Stats:        make([]api.ComposeContainerStats, 0, len(list.Data)),
	}
	for _, r := range list.Data {
		name := strings.TrimPrefix(strings.TrimSpace(r.Name), "/")
		if name == "" {
			continue
		}
		res.Stats = append(res.Stats, api.ComposeContainerStats{
			Name: name, CPU: r.CPU, MemoryUsed: int64(r.MemUse), MemoryLimit: int64(r.MemLim),
			NetIn: int64(r.NetIn), NetOut: int64(r.NetOut), BlockIn: int64(r.BlockIn), BlockOut: int64(r.BlockOut),
			PIDs: int(r.PIDs),
		})
	}
	slices.SortFunc(res.Stats, func(a, b api.ComposeContainerStats) int { return strings.Compare(a.Name, b.Name) })
	return res, nil
}

func readStats(ctx context.Context, rpc addons.RPCCaller) (api.ComposeContainerStatsResponse, error) {
	raw, err := rpc.Call(ctx, "Compose", "getStats", listParams)
	if err != nil {
		return api.ComposeContainerStatsResponse{}, err
	}
	return ParseStats(raw)
}

// 실시간 CPU·메모리(container-stats-live). Compose.getStats는 compose 설정의 통계 캐시 시간(기본 60초) 동안 같은 값을
// 주고, 그 캐시만 지우는 RPC가 없다(clearCacheFiles는 프로젝트 목록 캐시까지 모두 지워 목록마다 docker compose ps를
// 다시 돌게 한다). 그래서 실시간 보기는 Compose.doContainerCommand로 docker stats --no-stream을 직접 실행하고 출력을
// getStats와 같은 형식·단위로 읽는다. doContainerCommand는 부를 때마다 OMV의 컨테이너 목록 캐시를 지운다(docker container
// ls를 다시 돌 뿐 프로젝트·서비스 캐시는 그대로다).
const (
	// liveStatsArgs는 docker stats의 인자다(고정값). 형식은 compose 플러그인 getStats의 --format과 같다. doContainerCommand가
	// 셸에서 이스케이프 없이 실행하므로 형식을 큰따옴표로 감싼다(중괄호 확장 방지).
	liveStatsArgs = `--no-stream --format "{{.ID}},{{.Name}},{{.CPUPerc}},{{.MemUsage}},{{.MemPerc}},{{.NetIO}},{{.BlockIO}},{{.PIDs}}"`
	// liveStatsLimit은 docker stats 출력의 상한이다(컨테이너 하나가 한 줄, 100바이트 남짓).
	liveStatsLimit = 256 << 10
	// liveTTL은 실시간 값을 세션 사이에 함께 쓰는 시간이다. 창 여럿이 켜 두어도 docker stats는 이 간격보다 자주 돌지 않는다.
	liveTTL = 2 * time.Second
	// liveTimeout은 docker stats 한 번을 기다리는 시간이다(보통 2초 남짓, 컨테이너가 많거나 바쁘면 더 걸린다).
	liveTimeout = 30 * time.Second
)

// readLiveStats는 실행 중인 컨테이너의 지금 CPU·메모리다(docker stats --no-stream). 대상은 받지 않고 브라우저 값은 명령에
// 들어가지 않는다. 결과는 liveTTL 동안 세션 사이에 함께 쓴다.
func readLiveStats(views containerViews, poll time.Duration) queryFunc {
	return func(ctx context.Context, req addons.ActionRequest) (any, error) {
		if req.Target != "" {
			return nil, addons.ErrInvalidTarget
		}
		return views.live.Get(ctx, false, func(ctx context.Context) (api.ComposeContainerStatsResponse, error) {
			var filename string
			params := map[string]string{"command": "stats", "command2": liveStatsArgs, "id": ""}
			if err := addons.CallInto(ctx, req.RPC, "Compose", "doContainerCommand", params, &filename); err != nil {
				return api.ComposeContainerStatsResponse{}, err
			}
			text, cut, err := addons.ReadBg(ctx, req.RPC, filename, poll, liveStatsLimit)
			if err != nil {
				if omvRefused(err) {
					return api.ComposeContainerStatsResponse{}, fmt.Errorf("%w: %w", addons.ErrActionFailed, err)
				}
				return api.ComposeContainerStatsResponse{}, err
			}
			return ParseLiveStats(text, cut), nil
		})
	}
}

// ParseLiveStats는 docker stats --format(liveStatsArgs) 출력을 getStats와 같은 응답으로 읽는다. 이름 순서다. compose 설정의
// "명령 보이기"를 켜면 OMV가 출력 앞에 명령줄을 붙이므로, 칸 수가 맞지 않거나 이름이 컨테이너 이름 형식이 아닌 줄은
// 버린다. cut이면 마지막 줄은 잘렸을 수 있어 버린다.
func ParseLiveStats(text string, cut bool) api.ComposeContainerStatsResponse {
	res := api.ComposeContainerStatsResponse{
		AddonSources: api.AddonSources{Sources: []string{Source}},
		Stats:        []api.ComposeContainerStats{},
	}
	lines := strings.Split(text, "\n")
	if cut && len(lines) > 0 {
		lines = lines[:len(lines)-1]
	}
	for _, line := range lines {
		f := strings.Split(strings.TrimSpace(line), ",")
		if len(f) != 8 {
			continue
		}
		name := strings.TrimPrefix(strings.TrimSpace(f[1]), "/")
		if !ValidContainerName(name) {
			continue
		}
		memUse, memLim := omvBytePair(f[3])
		netIn, netOut := omvBytePair(f[5])
		blockIn, blockOut := omvBytePair(f[6])
		res.Stats = append(res.Stats, api.ComposeContainerStats{
			Name: name, CPU: phpFloat(strings.ReplaceAll(f[2], "%", "")), MemoryUsed: memUse, MemoryLimit: memLim,
			NetIn: netIn, NetOut: netOut, BlockIn: blockIn, BlockOut: blockOut, PIDs: int(phpFloat(f[7])),
		})
	}
	slices.SortFunc(res.Stats, func(a, b api.ComposeContainerStats) int { return strings.Compare(a.Name, b.Name) })
	return res
}

// omvBytePair는 "12.5MiB / 7.6GiB" 같은 docker stats 칸 하나를 두 값으로 읽는다.
func omvBytePair(s string) (int64, int64) {
	a, b, _ := strings.Cut(s, "/")
	return omvBytes(a), omvBytes(b)
}

// omvBytes는 compose 플러그인 getStats의 convertToBytes와 같다. 앞의 숫자에 단위 글자(k, m, g, t, p 순서로 처음 찾은
// 것)의 1024 거듭제곱을 곱한다. docker의 10진 단위(kB, MB)도 1024로 보지만, 켜고 끌 때 값이 달라지지 않게 그대로 따른다.
func omvBytes(s string) int64 {
	l := strings.ToLower(strings.TrimSpace(s))
	level := 1.0
	for i, unit := range []string{"k", "m", "g", "t", "p"} {
		if strings.Contains(l, unit) {
			level = math.Pow(1024, float64(i+1))
			break
		}
	}
	return int64(phpFloat(l) * level)
}

// phpFloat은 PHP floatval처럼 앞쪽의 숫자만 읽는다(숫자가 없으면 0, docker가 막 시작한 컨테이너에 주는 "--"도 0).
func phpFloat(s string) float64 {
	s = strings.TrimSpace(s)
	end := 0
	for end < len(s) && (s[end] >= '0' && s[end] <= '9' || s[end] == '.' || (end == 0 && (s[end] == '-' || s[end] == '+'))) {
		end++
	}
	for ; end > 0; end-- {
		if v, err := strconv.ParseFloat(s[:end], 64); err == nil {
			return v
		}
	}
	return 0
}

// findContainer는 name이 지금 목록에 있는 컨테이너인지 확인한다. 대상 확인에는 세션 사이 캐시가 아니라 OMV에 묻는다
// (OMV도 캐시 시간 동안 같은 목록을 주므로 방금 만든 컨테이너는 없을 수 있다).
func findContainer(ctx context.Context, rpc addons.RPCCaller, name string) error {
	if !ValidContainerName(name) {
		return addons.ErrInvalidTarget
	}
	raw, err := rpc.Call(ctx, "Compose", "getContainerList", listParams)
	if err != nil {
		return err
	}
	list, err := ParseContainerList(raw, nil)
	if err != nil {
		return err
	}
	if !slices.ContainsFunc(list.Containers, func(c api.ComposeContainerInfo) bool { return c.Name == name }) {
		return addons.ErrInvalidTarget
	}
	return nil
}

// clearOMVCache는 compose 플러그인의 목록 캐시 파일을 모두 지운다(프로젝트, 서비스, 컨테이너, 통계 등). 조작이 끝난 뒤
// 부르므로 조작의 제한 시간과 끊김을 따르지 않고 clearTimeout까지만 기다린다. 실패해도 조작은 성공으로 두고 로그만
// 남긴다(다음 캐시 시간이 지나면 새 값이 온다).
func clearOMVCache(ctx context.Context, rpc addons.RPCCaller) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), clearTimeout)
	defer cancel()
	if _, err := rpc.Call(ctx, "Compose", "clearCacheFiles", nil); err != nil && !omvMissing(err) {
		log.Printf("container-manager: clear compose cache: %v", err)
	}
}

// clearTimeout은 조작 뒤 캐시 지우기를 기다리는 시간이다.
const clearTimeout = 15 * time.Second

// omvMissing은 err가 OMV에 그 메서드가 없다는 응답(404)인지다. 캐시가 생기기 전의 compose 플러그인에는
// Compose.clearCacheFiles가 없을 수 있고, 그때는 지울 캐시도 없다.
func omvMissing(err error) bool {
	var oe *omv.Error
	return errors.As(err, &oe) && oe.FromRPC() && oe.HTTPStatus == http.StatusNotFound
}

// runContainer는 docker <명령> <이름>을 실행하는 조작이다.
//
// Compose.doContainerCommand는 파라미터를 검사하지 않고 "docker command command2 id"를 이스케이프 없이 셸에서 실행한다.
// 그래서 command는 고정값, command2는 빈 문자열(빠지면 PHP 경고)이고, 이름은 형식을 검사한 뒤 지금 목록에 있는지까지
// 확인한다. 서버 백그라운드 작업(compose 명령, 시스템 업데이트)이 도는 동안에는 거절한다. 끝나면(실패해도) OMV와 maru의
// 목록 캐시를 비운다.
func runContainer(c containerCommand, views containerViews, projects *addons.SharedCache[api.ComposeProjectsResponse], poll time.Duration) func(context.Context, addons.ActionRequest) error {
	return func(ctx context.Context, req addons.ActionRequest) error {
		if req.Jobs != nil && req.Jobs.Busy() {
			return errJobBusy
		}
		if err := findContainer(ctx, req.RPC, req.Target); err != nil {
			return err
		}
		defer func() {
			clearOMVCache(ctx, req.RPC)
			views.invalidate()
			projects.Invalidate()
		}()
		var filename string
		params := map[string]string{"command": c.Docker, "command2": "", "id": req.Target}
		if err := addons.CallInto(ctx, req.RPC, "Compose", "doContainerCommand", params, &filename); err != nil {
			return err
		}
		return addons.WaitBg(ctx, req.RPC, filename, poll)
	}
}

// containerOutput은 docker <명령> <인자> <이름>을 실행하고 출력을 끝까지 읽는다(로그, inspect). 실패하면 OMV가 출력
// 읽기에서 예외를 던지므로 조작 실패다.
func containerOutput(ctx context.Context, rpc addons.RPCCaller, poll time.Duration, cmd, args, name string, limit int) (string, bool, error) {
	if err := findContainer(ctx, rpc, name); err != nil {
		return "", false, err
	}
	var filename string
	params := map[string]string{"command": cmd, "command2": args, "id": name}
	if err := addons.CallInto(ctx, rpc, "Compose", "doContainerCommand", params, &filename); err != nil {
		return "", false, err
	}
	text, cut, err := addons.ReadBg(ctx, rpc, filename, poll, limit)
	if err != nil {
		if omvRefused(err) {
			return "", false, fmt.Errorf("%w: %w", addons.ErrActionFailed, err)
		}
		return "", false, err
	}
	return text, cut, nil
}

// readContainerLogs는 컨테이너의 최근 로그다(docker logs, 마지막 logsTail줄, 시각 포함).
func readContainerLogs(poll time.Duration) queryFunc {
	return func(ctx context.Context, req addons.ActionRequest) (any, error) {
		text, cut, err := containerOutput(ctx, req.RPC, poll, "logs", containerLogsArgs, req.Target, logsLimit)
		if err != nil {
			return nil, err
		}
		return plainOutput(text, cut), nil
	}
}

// plainOutput은 실패 표시가 붙지 않는 명령의 출력이다(docker 명령은 실패하면 OMV가 출력 대신 예외를 준다).
func plainOutput(text string, cut bool) api.ComposeOutput {
	if cut {
		if i := strings.LastIndexByte(text, '\n'); i >= 0 {
			text = text[:i+1]
		}
	}
	res := api.ComposeOutput{OK: true, Truncated: cut, Output: cleanText(strings.TrimRight(text, "\n")+"\n", 0)}
	if strings.TrimSpace(res.Output) == "" {
		res.Output = ""
	}
	return res
}

// inspectContainer는 컨테이너의 상세 정보다(docker inspect).
func inspectContainer(poll time.Duration) queryFunc {
	return func(ctx context.Context, req addons.ActionRequest) (any, error) {
		text, cut, err := containerOutput(ctx, req.RPC, poll, "inspect", "", req.Target, inspectLimit)
		if err != nil {
			return nil, err
		}
		return ParseInspect(text, cut), nil
	}
}

// pruneContainers는 정지된 컨테이너를 모두 지운다(Compose.doPrune의 container prune, docker container prune --force).
// command는 OMV가 스키마(rpc.compose.doprune)의 정해진 값으로만 받는다. 서버 백그라운드 작업이 도는 동안에는 거절한다.
func pruneContainers(views containerViews, projects *addons.SharedCache[api.ComposeProjectsResponse], poll time.Duration) queryFunc {
	return func(ctx context.Context, req addons.ActionRequest) (any, error) {
		if req.Target != "" {
			return nil, addons.ErrInvalidTarget
		}
		if req.Jobs != nil && req.Jobs.Busy() {
			return nil, errJobBusy
		}
		defer func() {
			clearOMVCache(ctx, req.RPC)
			views.invalidate()
			projects.Invalidate()
		}()
		var filename string
		if err := addons.CallInto(ctx, req.RPC, "Compose", "doPrune", map[string]string{"command": "container prune"}, &filename); err != nil {
			return nil, err
		}
		text, cut, err := addons.ReadBg(ctx, req.RPC, filename, poll, outputLimit)
		if err != nil {
			if omvRefused(err) {
				return nil, fmt.Errorf("%w: %w", addons.ErrActionFailed, err)
			}
			return nil, err
		}
		return plainOutput(text, cut), nil
	}
}

// refreshCache는 OMV와 maru의 목록 캐시를 비운다(새로 고침, compose 작업이 끝난 뒤). 다음 목록 요청이 docker에 다시 묻는다.
// 메서드가 없는 플러그인(캐시가 없다)이면 maru의 캐시만 비우고 성공으로 둔다. 프론트는 이 조작이 실패해도(다른 조작이
// 같은 빈 대상으로 진행 중이면 409) 목록을 새로 받는다.
func refreshCache(views containerViews, projects *addons.SharedCache[api.ComposeProjectsResponse]) func(context.Context, addons.ActionRequest) error {
	return func(ctx context.Context, req addons.ActionRequest) error {
		if req.Target != "" {
			return addons.ErrInvalidTarget
		}
		defer func() {
			views.invalidate()
			projects.Invalidate()
		}()
		if _, err := req.RPC.Call(ctx, "Compose", "clearCacheFiles", nil); err != nil && !omvMissing(err) {
			return err
		}
		return nil
	}
}

// inspectDoc은 docker inspect 출력의 한 항목에서 읽는 칸이다.
type inspectDoc struct {
	ID      string   `json:"Id"`
	Created string   `json:"Created"`
	Path    string   `json:"Path"`
	Args    []string `json:"Args"`
	State   struct {
		Status     string `json:"Status"`
		ExitCode   int    `json:"ExitCode"`
		StartedAt  string `json:"StartedAt"`
		FinishedAt string `json:"FinishedAt"`
		Health     *struct {
			Status string `json:"Status"`
		} `json:"Health"`
	} `json:"State"`
	Image        string `json:"Image"`
	Name         string `json:"Name"`
	RestartCount int    `json:"RestartCount"`
	HostConfig   struct {
		RestartPolicy struct {
			Name              string `json:"Name"`
			MaximumRetryCount int    `json:"MaximumRetryCount"`
		} `json:"RestartPolicy"`
	} `json:"HostConfig"`
	Mounts []struct {
		Type        string `json:"Type"`
		Name        string `json:"Name"`
		Source      string `json:"Source"`
		Destination string `json:"Destination"`
		RW          bool   `json:"RW"`
	} `json:"Mounts"`
	Config struct {
		Image  string            `json:"Image"`
		Env    []string          `json:"Env"`
		Labels map[string]string `json:"Labels"`
	} `json:"Config"`
	NetworkSettings struct {
		Ports map[string][]struct {
			HostIP   string `json:"HostIp"`
			HostPort string `json:"HostPort"`
		} `json:"Ports"`
		Networks map[string]struct {
			IPAddress         string `json:"IPAddress"`
			GlobalIPv6Address string `json:"GlobalIPv6Address"`
		} `json:"Networks"`
	} `json:"NetworkSettings"`
}

// inspectPortKey는 NetworkSettings.Ports의 키다(80/tcp).
var inspectPortKey = regexp.MustCompile(`^([0-9]+)/([a-z]+)$`)

// ParseInspect는 docker inspect 출력(항목 하나의 JSON 배열)을 읽는다. 읽지 못하면(잘렸거나 모르는 모양) 원문만 준다.
func ParseInspect(text string, cut bool) api.ComposeContainerDetail {
	res := api.ComposeContainerDetail{
		Raw:      cleanText(strings.TrimRight(text, "\n")+"\n", 0),
		Ports:    []api.ComposePort{},
		Mounts:   []api.ComposeMount{},
		Networks: []api.ComposeNetworkLink{},
		Env:      []api.ComposeKeyValue{},
		Labels:   []api.ComposeKeyValue{},
	}
	if cut {
		return res
	}
	var docs []inspectDoc
	if err := json.Unmarshal(bytes.TrimSpace([]byte(inspectJSON(text))), &docs); err != nil || len(docs) == 0 {
		return res
	}
	d := docs[0]
	res.Parsed = true
	res.ID = d.ID
	res.Name = strings.TrimPrefix(d.Name, "/")
	res.Image = d.Config.Image
	res.ImageID = d.Image
	res.Created = inspectTime(d.Created)
	res.StartedAt = inspectTime(d.State.StartedAt)
	res.FinishedAt = inspectTime(d.State.FinishedAt)
	res.State = strings.ToLower(d.State.Status)
	if d.State.Health != nil {
		res.Health = strings.ToLower(d.State.Health.Status)
	}
	res.ExitCode = d.State.ExitCode
	res.RestartCount = d.RestartCount
	res.RestartPolicy = d.HostConfig.RestartPolicy.Name
	if res.RestartPolicy == "" {
		res.RestartPolicy = "no"
	}
	if res.RestartPolicy == "on-failure" && d.HostConfig.RestartPolicy.MaximumRetryCount > 0 {
		res.RestartPolicy += ":" + strconv.Itoa(d.HostConfig.RestartPolicy.MaximumRetryCount)
	}
	res.Command = strings.TrimSpace(strings.Join(append([]string{d.Path}, d.Args...), " "))

	keys := make([]string, 0, len(d.NetworkSettings.Ports))
	for k := range d.NetworkSettings.Ports {
		keys = append(keys, k)
	}
	slices.SortFunc(keys, comparePortKeys)
	for _, k := range keys {
		m := inspectPortKey.FindStringSubmatch(k)
		if m == nil {
			continue
		}
		target, _ := strconv.Atoi(m[1])
		bindings := d.NetworkSettings.Ports[k]
		if len(bindings) == 0 {
			addPort(&res.Ports, api.ComposePort{Target: target, Protocol: m[2], Addresses: []string{}}, "")
			continue
		}
		for _, b := range bindings {
			published, err := strconv.Atoi(b.HostPort)
			if err != nil {
				continue
			}
			addr := strings.TrimSuffix(strings.TrimPrefix(b.HostIP, "["), "]")
			if addr == "" {
				addr = "0.0.0.0"
			}
			addPort(&res.Ports, api.ComposePort{Published: published, Target: target, Protocol: m[2], Addresses: []string{}}, addr)
		}
	}
	for _, m := range d.Mounts {
		res.Mounts = append(res.Mounts, api.ComposeMount{
			Type: m.Type, Source: m.Source, Name: m.Name, Destination: m.Destination, ReadOnly: !m.RW,
		})
	}
	slices.SortFunc(res.Mounts, func(a, b api.ComposeMount) int { return strings.Compare(a.Destination, b.Destination) })
	for name, n := range d.NetworkSettings.Networks {
		res.Networks = append(res.Networks, api.ComposeNetworkLink{Name: name, IPAddress: n.IPAddress, IPv6Address: n.GlobalIPv6Address})
	}
	slices.SortFunc(res.Networks, func(a, b api.ComposeNetworkLink) int { return strings.Compare(a.Name, b.Name) })
	for _, e := range d.Config.Env {
		name, value, _ := strings.Cut(e, "=")
		res.Env = append(res.Env, api.ComposeKeyValue{Name: name, Value: value})
	}
	for k, v := range d.Config.Labels {
		res.Labels = append(res.Labels, api.ComposeKeyValue{Name: k, Value: v})
	}
	slices.SortFunc(res.Labels, func(a, b api.ComposeKeyValue) int { return strings.Compare(a.Name, b.Name) })
	return res
}

// inspectJSON은 출력에서 JSON 배열이 시작하는 줄부터다. compose 설정의 "명령 보이기"(showcmd)를 켜면 OMV가 출력 앞에
// 실행한 명령 줄과 빈 줄을 붙이기 때문이다.
func inspectJSON(text string) string {
	if strings.HasPrefix(strings.TrimLeft(text, " \t\r\n"), "[") {
		return text
	}
	if i := strings.Index(text, "\n["); i >= 0 {
		return text[i+1:]
	}
	return text
}

// comparePortKeys는 "80/tcp" 꼴의 키를 포트 번호, 프로토콜 순서로 비교한다.
func comparePortKeys(a, b string) int {
	pa, _, _ := strings.Cut(a, "/")
	pb, _, _ := strings.Cut(b, "/")
	na, _ := strconv.Atoi(pa)
	nb, _ := strconv.Atoi(pb)
	if na != nb {
		return na - nb
	}
	return strings.Compare(a, b)
}

// inspectTime은 docker inspect의 시각(RFC 3339, 나노초)을 UTC RFC 3339로 바꾼다. 비었거나 아직 아니면(0001년) 빈 문자열이다.
func inspectTime(s string) string {
	t, err := time.Parse(time.RFC3339Nano, s)
	if err != nil || t.Year() <= 1 {
		return ""
	}
	return t.UTC().Format(time.RFC3339)
}
