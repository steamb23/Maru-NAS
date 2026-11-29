package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"maru/backend/internal/addons/containermanager"
	"maru/backend/internal/api"
	"maru/backend/internal/jobs"
	"maru/backend/internal/omv/omvfake"
)

// 가짜 OMV의 compose 프로젝트(omvfake.DefaultComposeConfig).
const (
	composeMedia   = "c0ffee00-0000-4000-8000-000000000001"
	composeCloud   = "c0ffee00-0000-4000-8000-000000000002"
	composeDNS     = "c0ffee00-0000-4000-8000-000000000003"
	composeBuilder = "c0ffee00-0000-4000-8000-000000000004"
	composeFlaky   = "c0ffee00-0000-4000-8000-000000000005"
	composeMissing = "c0ffee00-0000-4000-8000-0000000000ff"
)

// composeEnv는 컨테이너 관리자와 compose 플러그인이 있는 환경이다.
func composeEnv(t *testing.T) (*env, *jobs.Manager) {
	t.Helper()
	m := jobs.New(jobs.Config{Store: jobs.NewMemoryStore(), BootID: func() string { return "boot" }})
	t.Cleanup(m.Close)
	e := newEnv(t, envOptions{
		addons:  testRegistry(t, containermanager.NewPoll(time.Millisecond)),
		plugins: &fakePlugins{installed: map[string]bool{"openmediavault-compose": true}},
		jobs:    m,
	})
	return e, m
}

func composeAct(b *browser, action, target string, input any) *httptest.ResponseRecorder {
	req := api.ActionRequest{Target: target}
	if input != nil {
		req.Input, _ = json.Marshal(input)
	}
	return b.do(http.MethodPost, "/api/addons/container-manager/actions/"+action, req)
}

func composeFile(t *testing.T, e *env, uuid string) omvfake.ComposeFile {
	t.Helper()
	for _, f := range e.fake.ComposeConfig().Files {
		if f.UUID == uuid {
			return f
		}
	}
	t.Fatalf("no compose file %s", uuid)
	return omvfake.ComposeFile{}
}

func TestComposeList(t *testing.T) {
	e, _ := composeEnv(t)
	b := e.browser()
	wantStatus(t, b.login("admin", "admin"), http.StatusOK)

	rec := b.do(http.MethodGet, "/api/addons/container-manager", nil)
	wantStatus(t, rec, http.StatusOK)
	res := decode[api.ComposeProjectsResponse](t, rec)
	var names []string
	byName := map[string]api.ComposeProject{}
	for _, p := range res.Projects {
		names = append(names, p.Name)
		byName[p.Name] = p
	}
	if !res.Configured || !slices.Equal(names, []string{"builder", "cloud", "dns", "flaky", "media"}) {
		t.Fatalf("list = %v %v", res.Configured, names)
	}
	media, cloud, dns, builder := byName["media"], byName["cloud"], byName["dns"], byName["builder"]
	if !slices.Equal(media.States, []string{"up"}) || len(media.Ports) != 1 || !slices.Equal(media.Ports[0].Addresses, []string{"0.0.0.0", "::"}) {
		t.Errorf("media = %+v", media)
	}
	// 선택 컨테이너(dbadmin)는 빠지고, 열지 않은 포트(expose)는 게시 포트가 0이다.
	if len(cloud.Containers) != 2 || cloud.Containers[1].Service != "db" || len(cloud.Ports) != 2 || cloud.Ports[1].Published != 0 {
		t.Errorf("cloud = %+v", cloud)
	}
	if !slices.Equal(dns.States, []string{"stopped"}) || dns.Ports[1].Addresses[0] != "127.0.0.1" {
		t.Errorf("dns = %+v", dns)
	}
	if !slices.Equal(builder.States, []string{"down"}) || !builder.Build || len(builder.Containers) != 0 {
		t.Errorf("builder = %+v", builder)
	}

	// 관리자가 아니면 쓸 수 없다.
	u := e.browser()
	wantStatus(t, u.login("user", "user"), http.StatusOK)
	wantCode(t, u.do(http.MethodGet, "/api/addons/container-manager", nil), http.StatusForbidden, api.ErrAdminRequired)
	wantCode(t, composeAct(u, "up", "", api.ComposeCommandInput{UUIDs: []string{composeMedia}}), http.StatusForbidden, api.ErrAdminRequired)
}

func TestComposeListNotConfigured(t *testing.T) {
	e, _ := composeEnv(t)
	cfg := omvfake.DefaultComposeConfig()
	cfg.NoFolder = true
	e.fake.SetComposeConfig(cfg)
	b := e.browser()
	wantStatus(t, b.login("admin", "admin"), http.StatusOK)
	rec := b.do(http.MethodGet, "/api/addons/container-manager", nil)
	wantStatus(t, rec, http.StatusOK)
	if res := decode[api.ComposeProjectsResponse](t, rec); res.Configured || len(res.Projects) != 0 {
		t.Errorf("res = %+v", res)
	}
}

func TestComposeFileAndGlobalEnv(t *testing.T) {
	e, _ := composeEnv(t)
	b := e.browser()
	wantStatus(t, b.login("admin", "admin"), http.StatusOK)

	rec := b.do(http.MethodGet, "/api/addons/container-manager?file="+composeCloud, nil)
	wantStatus(t, rec, http.StatusOK)
	f := decode[api.ComposeFileResponse](t, rec)
	want := composeFile(t, e, composeCloud)
	if f.Name != "cloud" || f.Body != want.Body || f.Env != want.Env || f.Override != want.Override {
		t.Errorf("file = %+v", f)
	}
	for _, bad := range []string{composeMissing, "../etc", ""} {
		if rec := b.do(http.MethodGet, "/api/addons/container-manager?file="+bad, nil); rec.Code == http.StatusOK {
			t.Errorf("file %q: %d", bad, rec.Code)
		}
	}

	rec = b.do(http.MethodGet, "/api/addons/container-manager?view=global-env", nil)
	wantStatus(t, rec, http.StatusOK)
	if g := decode[api.ComposeGlobalEnvResponse](t, rec); !g.Enabled || !strings.Contains(g.Body, "TZ=Etc/UTC") {
		t.Errorf("global env = %+v", g)
	}
	wantStatus(t, composeAct(b, "global-env-save", "", api.ComposeGlobalEnvInput{Enabled: false, Body: "TZ=Etc/UTC\n"}), http.StatusNoContent)
	if c := e.fake.ComposeConfig(); c.GlobalEnvEnabled || c.GlobalEnv != "TZ=Etc/UTC\n" {
		t.Errorf("saved global env = %v %q", c.GlobalEnvEnabled, c.GlobalEnv)
	}
	wantCode(t, composeAct(b, "global-env-save", "", map[string]any{"enabled": true, "body": "", "extra": 1}), http.StatusBadRequest, api.ErrBadRequest)
}

func TestComposeCreate(t *testing.T) {
	e, _ := composeEnv(t)
	b := e.browser()
	wantStatus(t, b.login("admin", "admin"), http.StatusOK)
	body := "services:\n  app:\n    image: example/app:1\n"

	for _, name := range []string{"", "Bad", "a/b", "../x"} {
		wantCode(t, composeAct(b, "create", "", api.ComposeFileInput{Name: name, Body: body}), http.StatusBadRequest, api.ErrBadRequest)
	}
	wantCode(t, composeAct(b, "create", "", api.ComposeFileInput{Name: "cloud", Body: body}), http.StatusConflict, api.ErrComposeNameTaken)

	rec := composeAct(b, "create", "", api.ComposeFileInput{Name: "new-app", Description: "New", Body: body, Env: "A=1\n"})
	wantStatus(t, rec, http.StatusOK)
	created := decode[api.ComposeCreated](t, rec)
	f := composeFile(t, e, created.UUID)
	if f.Name != "new-app" || f.Body != body || !f.ShowEnv || f.ShowOverride {
		t.Errorf("created = %+v", f)
	}

	// OMV가 검사에서 거절하면 그 문구를 detail로 준다.
	rec = composeAct(b, "create", "", api.ComposeFileInput{Name: "tabs", Body: "services:\n  app:\n\timage: x\n"})
	wantCode(t, rec, http.StatusUnprocessableEntity, api.ErrComposeRejected)
	if d := decode[api.ErrorResponse](t, rec).Detail; !strings.Contains(d, "yaml: line 3:") || !strings.Contains(d, "test.yml") {
		t.Errorf("detail = %q", d)
	}
}

func TestComposeSave(t *testing.T) {
	e, _ := composeEnv(t)
	b := e.browser()
	wantStatus(t, b.login("admin", "admin"), http.StatusOK)
	in := api.ComposeFileInput{Description: "Changed", Body: "services:\n  app:\n    image: example/cloud:31\n", Env: "", Override: ""}

	wantStatus(t, composeAct(b, "save", composeCloud, in), http.StatusNoContent)
	f := composeFile(t, e, composeCloud)
	// 이름은 그대로이고, 내용이 비어도 워크벤치의 칸 펼침은 남긴다.
	if f.Name != "cloud" || f.Description != "Changed" || f.Body != in.Body || f.Env != "" || !f.ShowEnv || !f.ShowOverride {
		t.Errorf("saved = %+v", f)
	}

	renamed := in
	renamed.Name = "other"
	wantCode(t, composeAct(b, "save", composeCloud, renamed), http.StatusBadRequest, api.ErrBadRequest)
	header := in
	header.Description = "line\nservices:"
	wantCode(t, composeAct(b, "save", composeCloud, header), http.StatusBadRequest, api.ErrBadRequest)
	wantCode(t, composeAct(b, "save", composeMissing, in), http.StatusBadRequest, api.ErrBadRequest)
	wantCode(t, composeAct(b, "save", composeCloud, nil), http.StatusBadRequest, api.ErrBadRequest)

	bad := in
	bad.Override = "services:\n\tapp: {}\n"
	rec := composeAct(b, "save", composeCloud, bad)
	wantCode(t, rec, http.StatusUnprocessableEntity, api.ErrComposeRejected)
	if d := decode[api.ErrorResponse](t, rec).Detail; !strings.Contains(d, "test.override.yml") {
		t.Errorf("detail = %q", d)
	}
}

func TestComposeActionInput(t *testing.T) {
	e, _ := composeEnv(t)
	b := e.browser()
	wantStatus(t, b.login("admin", "admin"), http.StatusOK)
	// 입력을 받지 않는 조작에 입력을 주거나, 객체가 아니거나, 상한을 넘으면 거절한다.
	for _, body := range []string{
		`{"target":"` + composeCloud + `","input":{}}`,
		`{"target":"","input":[1]}`,
		`{"target":"","input":{"uuids":["` + strings.Repeat("a", 9000) + `"]}}`,
	} {
		action := "up"
		if strings.Contains(body, composeCloud) {
			action = "check"
		}
		rec := b.raw(http.MethodPost, "/api/addons/container-manager/actions/"+action, "application/json", []byte(body))
		if rec.Code != http.StatusBadRequest {
			t.Errorf("%s %.60s: %d", action, body, rec.Code)
		}
	}
	for _, uuids := range [][]string{nil, {"x"}, {composeCloud, composeCloud}, {composeMissing}, {composeCloud + "," + composeDNS}} {
		wantCode(t, composeAct(b, "up", "", api.ComposeCommandInput{UUIDs: uuids}), http.StatusBadRequest, api.ErrBadRequest)
	}
}

func TestComposeCommandJob(t *testing.T) {
	e, _ := composeEnv(t)
	b := e.browser()
	wantStatus(t, b.login("admin", "admin"), http.StatusOK)

	rec := composeAct(b, "up", "", api.ComposeCommandInput{UUIDs: []string{composeDNS, composeFlaky, composeBuilder}})
	wantStatus(t, rec, http.StatusOK)
	id := decode[api.ComposeJobStarted](t, rec).JobID
	text, state := readOutput(t, b, id)
	if state != api.JobFailed {
		t.Errorf("state = %s", state)
	}
	for _, want := range []string{"==> dns: docker compose up -d\n", "\n==> flaky: docker compose up -d\n", "*** ERROR #1 ***", "==> builder: docker compose up -d\n Container builder-builder-1  Creating"} {
		if !strings.Contains(text, want) {
			t.Errorf("output lacks %q:\n%s", want, text)
		}
	}
	waitUntil(t, "result", func() bool { return getJobs(t, b).Current == nil })
	recent := getJobs(t, b).Recent
	if len(recent) != 1 || recent[0].Kind != api.JobCompose || recent[0].Command != "up" || recent[0].Code != api.JobCodeComposeFailed {
		t.Fatalf("recent = %+v", recent)
	}
	var steps []string
	for _, s := range recent[0].Steps {
		steps = append(steps, s.Label+":"+s.State)
	}
	if !slices.Equal(steps, []string{"dns:succeeded", "flaky:failed", "builder:succeeded"}) {
		t.Errorf("steps = %v", steps)
	}
	if f := composeFile(t, e, composeDNS); f.State != "running" {
		t.Errorf("dns state = %q", f.State)
	}
}

func TestComposeBusy(t *testing.T) {
	e, _ := composeEnv(t)
	b := e.browser()
	wantStatus(t, b.login("admin", "admin"), http.StatusOK)
	e.fake.SetBgPolls(100000)
	wantStatus(t, composeAct(b, "pull", "", api.ComposeCommandInput{UUIDs: []string{composeMedia}}), http.StatusOK)
	// 작업이 도는 동안 다른 명령과 지우기는 거절한다.
	wantCode(t, composeAct(b, "restart", "", api.ComposeCommandInput{UUIDs: []string{composeCloud}}), http.StatusConflict, api.ErrJobBusy)
	wantCode(t, composeAct(b, "delete", composeCloud, nil), http.StatusConflict, api.ErrJobBusy)
	e.fake.DropBg()
	waitUntil(t, "job end", func() bool { return getJobs(t, b).Current == nil })
}

func TestComposeDeleteAndImport(t *testing.T) {
	e, _ := composeEnv(t)
	cfg := omvfake.DefaultComposeConfig()
	cfg.Files[1].DiskBody = "services:\n  app:\n    image: example/cloud:32\n"
	e.fake.SetComposeConfig(cfg)
	b := e.browser()
	wantStatus(t, b.login("admin", "admin"), http.StatusOK)

	wantStatus(t, composeAct(b, "import", composeCloud, nil), http.StatusNoContent)
	if f := composeFile(t, e, composeCloud); !strings.Contains(f.Body, "cloud:32") {
		t.Errorf("imported = %q", f.Body)
	}
	wantStatus(t, composeAct(b, "delete", composeDNS, nil), http.StatusNoContent)
	if composeHas(e, composeDNS) {
		t.Error("dns not deleted")
	}
	// deleteFile이 남긴 compose 모듈의 적용 대기를 maru가 적용한다(워크벤치에 알림이 남지 않게).
	if composeDirty(t, e) {
		t.Error("delete left pending changes")
	}
	wantCode(t, composeAct(b, "delete", composeDNS, nil), http.StatusBadRequest, api.ErrBadRequest)
}

func composeHas(e *env, uuid string) bool {
	return slices.ContainsFunc(e.fake.ComposeConfig().Files, func(f omvfake.ComposeFile) bool { return f.UUID == uuid })
}

func composeDirty(t *testing.T, e *env) bool {
	t.Helper()
	return len(e.fake.DirtyModules()) > 0
}

// 지우기·전역 환경 변수 저장은 적용 대기가 이미 있으면 바꾸지 않고, 바꾼 뒤 적용하지 못하면 compose_not_applied다.
func TestComposeApply(t *testing.T) {
	e, _ := composeEnv(t)
	b := e.browser()
	wantStatus(t, b.login("admin", "admin"), http.StatusOK)
	env := api.ComposeGlobalEnvInput{Enabled: true, Body: "TZ=Asia/Seoul\n"}

	data := omvfake.DefaultPluginData()
	data.Dirty = []string{"samba"}
	e.fake.SetPluginData(data)
	wantCode(t, composeAct(b, "delete", composeDNS, nil), http.StatusConflict, api.ErrConfigDirty)
	if !composeHas(e, composeDNS) {
		t.Error("deleted while dirty")
	}
	wantCode(t, composeAct(b, "global-env-save", "", env), http.StatusConflict, api.ErrConfigDirty)
	if c := e.fake.ComposeConfig(); c.GlobalEnv == env.Body {
		t.Error("global env saved while dirty")
	}

	data = omvfake.DefaultPluginData()
	data.FailApply = true
	e.fake.SetPluginData(data)
	wantCode(t, composeAct(b, "delete", composeDNS, nil), http.StatusBadGateway, api.ErrComposeNotApplied)
	if composeHas(e, composeDNS) {
		t.Error("dns not deleted")
	}
	if !composeDirty(t, e) {
		t.Error("failed apply should leave the change pending")
	}

	// 실패한 적용이 남긴 적용 대기를 비우고 다시 저장한다.
	data.Dirty = nil
	e.fake.SetPluginData(data)
	wantCode(t, composeAct(b, "global-env-save", "", env), http.StatusBadGateway, api.ErrComposeNotApplied)
	if c := e.fake.ComposeConfig(); c.GlobalEnv != env.Body {
		t.Errorf("global env = %q", c.GlobalEnv)
	}

	data = omvfake.DefaultPluginData()
	e.fake.SetPluginData(data)
	wantStatus(t, composeAct(b, "global-env-save", "", env), http.StatusNoContent)
	if composeDirty(t, e) {
		t.Error("global env save left pending changes")
	}
}

func TestComposeQueries(t *testing.T) {
	e, _ := composeEnv(t)
	cfg := omvfake.DefaultComposeConfig()
	cfg.Files[2].Body = "services:\n  dns:\n\timage: x\n"
	e.fake.SetComposeConfig(cfg)
	b := e.browser()
	wantStatus(t, b.login("admin", "admin"), http.StatusOK)

	query := func(action, target string) api.ComposeOutput {
		t.Helper()
		rec := composeAct(b, action, target, nil)
		wantStatus(t, rec, http.StatusOK)
		return decode[api.ComposeOutput](t, rec)
	}
	if ok := query("check", composeCloud); !ok.OK || ok.Output != "" {
		t.Errorf("check cloud = %+v", ok)
	}
	if bad := query("check", composeDNS); bad.OK || bad.ExitCode == nil || *bad.ExitCode != 1 || !strings.Contains(bad.Output, "line 3") || strings.Contains(bad.Output, "ERROR #") {
		t.Errorf("check dns = %+v", bad)
	}
	if logs := query("logs", composeMedia); !logs.OK || !strings.Contains(logs.Output, "media-1  | 2026-11-29T09:00:00.000000000Z Starting media") {
		t.Errorf("logs = %+v", logs)
	}
	if ps := query("ps", composeCloud); !ps.OK || !strings.Contains(ps.Output, "cloud-db-1") {
		t.Errorf("ps = %+v", ps)
	}
	wantCode(t, composeAct(b, "logs", composeMissing, nil), http.StatusBadRequest, api.ErrBadRequest)
	wantCode(t, composeAct(b, "check", "not-a-uuid", nil), http.StatusBadRequest, api.ErrBadRequest)
}
