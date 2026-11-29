package server

import (
	"net/http"
	"slices"
	"strings"
	"testing"

	"maru/backend/internal/api"
	"maru/backend/internal/omv/omvfake"
)

// 컨테이너 보기. 가짜 OMV의 컨테이너는 프로젝트 밖(omvfake.DefaultPluginData의 Containers)과 State가 있는 compose
// 프로젝트의 서비스("<프로젝트>-<서비스>-1")다.

func getContainers(t *testing.T, b *browser) api.ComposeContainersResponse {
	t.Helper()
	rec := b.do(http.MethodGet, "/api/addons/container-manager?view=containers", nil)
	wantStatus(t, rec, http.StatusOK)
	if strings.Contains(rec.Body.String(), "hmac") || strings.Contains(rec.Body.String(), "execurl") {
		t.Fatalf("container list leaks the terminal link: %s", rec.Body.String())
	}
	return decode[api.ComposeContainersResponse](t, rec)
}

func containerByName(res api.ComposeContainersResponse, name string) (api.ComposeContainerInfo, bool) {
	i := slices.IndexFunc(res.Containers, func(c api.ComposeContainerInfo) bool { return c.Name == name })
	if i < 0 {
		return api.ComposeContainerInfo{}, false
	}
	return res.Containers[i], true
}

// countCalls는 가짜 OMV가 받은 service.method 호출 수다.
func countCalls(e *env, service, method string) int {
	n := 0
	for _, c := range e.fake.Calls() {
		if c.Service == service && c.Method == method {
			n++
		}
	}
	return n
}

func TestContainerList(t *testing.T) {
	e, _ := composeEnv(t)
	b := e.browser()
	wantStatus(t, b.login("admin", "admin"), http.StatusOK)

	res := getContainers(t, b)
	if res.RuntimeStopped || res.LinkHost != "fake-nas.local" || len(res.FailedSources) != 0 {
		t.Fatalf("res = %+v", res)
	}
	app, ok := containerByName(res, "cloud-app-1")
	if !ok || app.Project != "cloud" || app.Service != "app" || app.State != "running" || len(app.Ports) != 1 || app.Ports[0].Published != 8080 {
		t.Errorf("cloud-app-1 = %+v", app)
	}
	media, _ := containerByName(res, "media-media-1")
	if len(media.Ports) != 1 || !slices.Equal(media.Ports[0].Addresses, []string{"0.0.0.0", "::"}) {
		t.Errorf("media ports = %+v", media.Ports)
	}
	// web은 bridge에 더해 가짜 OMV가 처음부터 lan에 연결해 둔 컨테이너다(network 칸은 docker처럼 연결을 따른다).
	web, ok := containerByName(res, "web")
	if !ok || web.Project != "" || web.Health != "healthy" || !slices.Equal(web.Networks, []string{"bridge", "lan"}) {
		t.Errorf("web = %+v", web)
	}
	if cache, _ := containerByName(res, "cache"); cache.State != "paused" {
		t.Errorf("cache = %+v", cache)
	}
	// down인 프로젝트(builder)에는 컨테이너가 없다.
	if _, ok := containerByName(res, "builder-builder-1"); ok {
		t.Error("builder has a container")
	}

	rec := b.do(http.MethodGet, "/api/addons/container-manager?view=container-stats", nil)
	wantStatus(t, rec, http.StatusOK)
	stats := decode[api.ComposeContainerStatsResponse](t, rec)
	var names []string
	for _, s := range stats.Stats {
		names = append(names, s.Name)
		if s.MemoryLimit <= 0 || s.PIDs <= 0 {
			t.Errorf("stats %s = %+v", s.Name, s)
		}
	}
	// 실행 중인 컨테이너만 있다(일시 정지·재시작 중·정지 빠짐).
	if slices.Contains(names, "cache") || slices.Contains(names, "backup") || !slices.Contains(names, "web") || !slices.Contains(names, "cloud-db-1") {
		t.Errorf("stats names = %v", names)
	}

	u := e.browser()
	wantStatus(t, u.login("user", "user"), http.StatusOK)
	wantCode(t, u.do(http.MethodGet, "/api/addons/container-manager?view=containers", nil), http.StatusForbidden, api.ErrAdminRequired)
	wantCode(t, composeAct(u, "container-stop", "web", nil), http.StatusForbidden, api.ErrAdminRequired)
}

// 프로젝트·서비스를 받지 못하면 컨테이너만 준다. 공유 폴더가 없는 것(프로젝트 없음)은 실패가 아니다.
func TestContainerListSources(t *testing.T) {
	e, _ := composeEnv(t)
	b := e.browser()
	wantStatus(t, b.login("admin", "admin"), http.StatusOK)

	cfg := omvfake.DefaultComposeConfig()
	cfg.NoFolder = true
	e.fake.SetComposeConfig(cfg)
	res := getContainers(t, b)
	if len(res.FailedSources) != 0 || len(res.Containers) == 0 {
		t.Errorf("no folder: %+v", res)
	}

	d := omvfake.DefaultPluginData()
	d.FailStats = true
	e.fake.SetPluginData(d)
	wantStatus(t, b.do(http.MethodGet, "/api/addons/container-manager?view=containers&refresh=1", nil), http.StatusOK)
	if rec := b.do(http.MethodGet, "/api/addons/container-manager?view=container-stats", nil); rec.Code < 500 {
		t.Errorf("stats failure = %d", rec.Code)
	}
}

// 목록이 비었으면 Docker가 도는지 본다.
func TestContainerListRuntimeStopped(t *testing.T) {
	e, _ := composeEnv(t)
	b := e.browser()
	wantStatus(t, b.login("admin", "admin"), http.StatusOK)
	cfg := omvfake.DefaultComposeConfig()
	for i := range cfg.Files {
		cfg.Files[i].State = ""
	}
	e.fake.SetComposeConfig(cfg)
	d := omvfake.DefaultPluginData()
	d.Containers = nil
	for i := range d.Services {
		if d.Services[i].Name == "Docker" {
			d.Services[i].Running = false
		}
	}
	e.fake.SetPluginData(d)
	if res := getContainers(t, b); !res.RuntimeStopped || len(res.Containers) != 0 {
		t.Errorf("res = %+v", res)
	}
}

func TestContainerCommands(t *testing.T) {
	e, _ := composeEnv(t)
	b := e.browser()
	wantStatus(t, b.login("admin", "admin"), http.StatusOK)

	state := func(name string) string {
		t.Helper()
		c, ok := containerByName(getContainers(t, b), name)
		if !ok {
			return "gone"
		}
		return c.State
	}
	run := func(action, target string) {
		t.Helper()
		wantStatus(t, composeAct(b, action, target, nil), http.StatusNoContent)
	}
	// 목록을 한 번 받아 캐시에 둔 뒤에도 조작 결과가 바로 보여야 한다(조작이 캐시를 비운다).
	if s := state("cloud-db-1"); s != "running" {
		t.Fatalf("cloud-db-1 = %s", s)
	}
	clears := countCalls(e, "Compose", "clearCacheFiles")
	run("container-stop", "cloud-db-1")
	if s := state("cloud-db-1"); s != "exited" {
		t.Errorf("after stop = %s", s)
	}
	if countCalls(e, "Compose", "clearCacheFiles") != clears+1 {
		t.Error("stop did not clear the OMV cache")
	}
	// 프로젝트 컨테이너 하나를 멈추면 프로젝트 목록에도 보인다.
	rec := b.do(http.MethodGet, "/api/addons/container-manager", nil)
	for _, p := range decode[api.ComposeProjectsResponse](t, rec).Projects {
		if p.Name == "cloud" && !slices.Equal(p.States, []string{"up", "stopped"}) {
			t.Errorf("cloud states = %v", p.States)
		}
	}
	run("container-start", "cloud-db-1")
	run("container-pause", "cloud-db-1")
	if s := state("cloud-db-1"); s != "paused" {
		t.Errorf("after pause = %s", s)
	}
	run("container-unpause", "cloud-db-1")
	run("container-restart", "cloud-db-1")
	if s := state("cloud-db-1"); s != "running" {
		t.Errorf("after restart = %s", s)
	}
	// 실행 중인 컨테이너는 지우지 않는다(-f 없이 보낸다). 정지된 것은 지운다.
	wantCode(t, composeAct(b, "container-remove", "web", nil), http.StatusBadGateway, api.ErrActionFailed)
	run("container-remove", "backup")
	if s := state("backup"); s != "gone" {
		t.Errorf("backup = %s", s)
	}
	// 명령은 고정값이고 인자(command2)는 비운다.
	for _, c := range e.fake.Calls() {
		if c.Method != "doContainerCommand" {
			continue
		}
		p := string(c.Params)
		if !strings.Contains(p, `"command2":""`) || strings.Contains(p, "-f") {
			t.Errorf("params = %s", p)
		}
	}
	// 실패한 명령(FailContainers)은 조작 실패다.
	wantCode(t, composeAct(b, "container-start", "broken", nil), http.StatusBadGateway, api.ErrActionFailed)
}

// 이름 형식이 맞지 않거나 지금 목록에 없는 대상은 OMV에 명령을 보내기 전에 거절한다.
func TestContainerTargets(t *testing.T) {
	e, _ := composeEnv(t)
	b := e.browser()
	wantStatus(t, b.login("admin", "admin"), http.StatusOK)
	before := countCalls(e, "Compose", "doContainerCommand")
	for _, target := range []string{"", "-f", "web;id", "web $(id)", "../web", "no-such-container"} {
		for _, action := range []string{"container-stop", "container-remove", "container-logs", "container-inspect"} {
			wantCode(t, composeAct(b, action, target, nil), http.StatusBadRequest, api.ErrBadRequest)
		}
	}
	if n := countCalls(e, "Compose", "doContainerCommand"); n != before {
		t.Errorf("doContainerCommand called %d times for bad targets", n-before)
	}
	wantCode(t, composeAct(b, "container-prune", "web", nil), http.StatusBadRequest, api.ErrBadRequest)
	wantCode(t, composeAct(b, "refresh", "web", nil), http.StatusBadRequest, api.ErrBadRequest)
}

// 서버 백그라운드 작업(compose 명령 등)이 도는 동안에는 상태를 바꾸는 컨테이너 조작을 거절한다. 로그와 상세 정보는 볼 수 있다.
func TestContainerBusy(t *testing.T) {
	e, _ := composeEnv(t)
	b := e.browser()
	wantStatus(t, b.login("admin", "admin"), http.StatusOK)
	e.fake.SetBgPolls(100000)
	wantStatus(t, composeAct(b, "pull", "", api.ComposeCommandInput{UUIDs: []string{composeMedia}}), http.StatusOK)
	wantCode(t, composeAct(b, "container-stop", "web", nil), http.StatusConflict, api.ErrJobBusy)
	wantCode(t, composeAct(b, "container-prune", "", nil), http.StatusConflict, api.ErrJobBusy)
	e.fake.DropBg()
	waitUntil(t, "job end", func() bool { return getJobs(t, b).Current == nil })
	e.fake.SetBgPolls(omvfake.DefaultBgPolls)
	wantStatus(t, composeAct(b, "container-logs", "web", nil), http.StatusOK)
}

func TestContainerQueries(t *testing.T) {
	e, _ := composeEnv(t)
	b := e.browser()
	wantStatus(t, b.login("admin", "admin"), http.StatusOK)

	rec := composeAct(b, "container-logs", "cloud-app-1", nil)
	wantStatus(t, rec, http.StatusOK)
	logs := decode[api.ComposeOutput](t, rec)
	// 색 제어 순서는 지운다.
	if !logs.OK || !strings.Contains(logs.Output, "2026-11-29T09:00:00.000000000Z Starting cloud-app-1") || strings.Contains(logs.Output, "\x1b") {
		t.Errorf("logs = %+v", logs)
	}
	if rec.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("logs cache-control = %q", rec.Header().Get("Cache-Control"))
	}

	rec = composeAct(b, "container-inspect", "web", nil)
	wantStatus(t, rec, http.StatusOK)
	d := decode[api.ComposeContainerDetail](t, rec)
	if !d.Parsed || d.Name != "web" || d.Health != "healthy" || d.RestartPolicy != "unless-stopped" || len(d.Mounts) != 2 ||
		len(d.Ports) != 1 || d.Ports[0].Published != 8081 || !slices.Equal(d.Ports[0].Addresses, []string{"0.0.0.0", "::"}) {
		t.Errorf("inspect = %+v", d)
	}
	if !slices.ContainsFunc(d.Env, func(kv api.ComposeKeyValue) bool { return kv.Name == "DB_PASSWORD" }) {
		t.Errorf("env = %+v", d.Env)
	}

	// 정지된 컨테이너를 모두 지운다. 실행 중·일시 정지는 남는다.
	rec = composeAct(b, "container-prune", "", nil)
	wantStatus(t, rec, http.StatusOK)
	if out := decode[api.ComposeOutput](t, rec); !out.OK || !strings.Contains(out.Output, "Deleted Containers:") {
		t.Errorf("prune = %+v", out)
	}
	res := getContainers(t, b)
	for _, name := range []string{"backup", "init", "broken", "dns-dns-1"} {
		if _, ok := containerByName(res, name); ok {
			t.Errorf("%s survived prune", name)
		}
	}
	for _, name := range []string{"web", "cache", "app"} {
		if _, ok := containerByName(res, name); !ok {
			t.Errorf("%s was pruned", name)
		}
	}

	// 새로 고침은 OMV 캐시를 비운다.
	clears := countCalls(e, "Compose", "clearCacheFiles")
	wantStatus(t, composeAct(b, "refresh", "", nil), http.StatusNoContent)
	if countCalls(e, "Compose", "clearCacheFiles") != clears+1 {
		t.Error("refresh did not clear the OMV cache")
	}
}

// 실시간 CPU·메모리는 doContainerCommand의 docker stats를 고정 인자로 실행해 읽는다. 주기 조작이라 같은 빈 대상의
// 조작을 막지 않고, 성공한 호출은 조작 기록에 남기지 않는다.
func TestContainerLiveStats(t *testing.T) {
	e, _ := composeEnv(t)
	b := e.browser()
	wantStatus(t, b.login("admin", "admin"), http.StatusOK)

	rec := composeAct(b, "container-stats-live", "", nil)
	wantStatus(t, rec, http.StatusOK)
	if rec.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("cache-control = %q", rec.Header().Get("Cache-Control"))
	}
	res := decode[api.ComposeContainerStatsResponse](t, rec)
	i := slices.IndexFunc(res.Stats, func(s api.ComposeContainerStats) bool { return s.Name == "web" })
	if i < 0 || res.Stats[i].MemoryLimit != 8<<30 || res.Stats[i].MemoryUsed <= 0 || res.Stats[i].PIDs <= 0 {
		t.Fatalf("stats = %+v", res.Stats)
	}
	if slices.ContainsFunc(res.Stats, func(s api.ComposeContainerStats) bool { return s.Name == "backup" }) {
		t.Errorf("stopped container in live stats: %+v", res.Stats)
	}
	var params []string
	for _, c := range e.fake.Calls() {
		if c.Service == "Compose" && c.Method == "doContainerCommand" {
			params = append(params, string(c.Params))
		}
	}
	if len(params) != 1 || !strings.Contains(params[0], `"command":"stats"`) || !strings.Contains(params[0], `"id":""`) {
		t.Errorf("doContainerCommand params = %v", params)
	}
	if countCalls(e, "Compose", "getStats") != 0 {
		t.Error("live stats used the cached getStats")
	}
	if strings.Contains(e.logs.String(), "action=container-stats-live") {
		t.Errorf("successful polled action was logged: %q", e.logs.String())
	}

	// 대상은 받지 않는다.
	wantCode(t, composeAct(b, "container-stats-live", "web", nil), http.StatusBadRequest, api.ErrBadRequest)

	// 진행 중이어도 같은 빈 대상의 새로 고침은 409를 받지 않는다. 새로 고침이 보관한 값을 버리므로 다음 호출은 OMV
	// 작업을 새로 시작하고 기다린다.
	wantStatus(t, composeAct(b, "refresh", "", nil), http.StatusNoContent)
	before := countCalls(e, "Compose", "doContainerCommand")
	e.fake.SetBgPolls(100000)
	done := make(chan int, 1)
	go func() { done <- composeAct(b, "container-stats-live", "", nil).Code }()
	waitUntil(t, "live stats start", func() bool { return countCalls(e, "Compose", "doContainerCommand") > before })
	wantStatus(t, composeAct(b, "refresh", "", nil), http.StatusNoContent)
	e.fake.DropBg()
	if code := <-done; code == http.StatusOK {
		t.Errorf("dropped live stats = %d", code)
	}
	e.fake.SetBgPolls(omvfake.DefaultBgPolls)

	// 실패는 기록한다.
	if !strings.Contains(e.logs.String(), `action=container-stats-live target="" result=`) {
		t.Errorf("failed polled action was not logged: %q", e.logs.String())
	}
}

// 캐시 지우기가 없는 옛 플러그인에서도 새로 고침은 성공한다.
func TestContainerRefreshWithoutCache(t *testing.T) {
	e, _ := composeEnv(t)
	b := e.browser()
	wantStatus(t, b.login("admin", "admin"), http.StatusOK)
	d := omvfake.DefaultPluginData()
	d.MissingMethods = []string{"Compose.clearCacheFiles"}
	e.fake.SetPluginData(d)
	wantStatus(t, composeAct(b, "refresh", "", nil), http.StatusNoContent)
	wantStatus(t, composeAct(b, "container-stop", "web", nil), http.StatusNoContent)
}
