package server

import (
	"encoding/json"
	"net/http"
	"reflect"
	"slices"
	"strings"
	"testing"

	"maru/backend/internal/api"
	"maru/backend/internal/jobs"
	"maru/backend/internal/omv/omvfake"
)

// getImages는 이미지 목록이다. 가짜 OMV의 목록은 금방 끝나므로 받는 중이 아닐 때까지 묻는다.
func getImages(t *testing.T, b *browser, refresh bool) api.ComposeImagesResponse {
	t.Helper()
	path := "/api/addons/container-manager?view=images"
	if refresh {
		path += "&refresh=1"
	}
	var res api.ComposeImagesResponse
	waitUntil(t, "image list", func() bool {
		rec := b.do(http.MethodGet, path, nil)
		wantStatus(t, rec, http.StatusOK)
		res = decode[api.ComposeImagesResponse](t, rec)
		path = "/api/addons/container-manager?view=images"
		return res.Loaded && !res.Loading
	})
	return res
}

func imageByRef(res api.ComposeImagesResponse, repo, tag string) (api.ComposeImage, bool) {
	i := slices.IndexFunc(res.Images, func(im api.ComposeImage) bool { return im.Repository == repo && im.Tag == tag })
	if i < 0 {
		return api.ComposeImage{}, false
	}
	return res.Images[i], true
}

// imageCmds는 가짜 OMV가 받은 Compose.doDockerImageCmd 파라미터다.
func imageCmds(e *env) []map[string]string {
	var out []map[string]string
	for _, c := range e.fake.Calls() {
		if c.Service == "Compose" && c.Method == "doDockerImageCmd" {
			var p map[string]string
			json.Unmarshal(c.Params, &p)
			out = append(out, p)
		}
	}
	return out
}

func TestImageList(t *testing.T) {
	e, _ := composeEnv(t)
	b := e.browser()
	wantStatus(t, b.login("admin", "admin"), http.StatusOK)

	res := getImages(t, b, false)
	if len(res.FailedSources) != 0 || len(res.Images) < 10 {
		t.Fatalf("res = %+v", res)
	}
	cloud, _ := imageByRef(res, "example/cloud", "30")
	if cloud.Ref != "example/cloud:30" || !cloud.InUse || !slices.Equal(cloud.Projects, []string{"cloud"}) || cloud.Update != "current" {
		t.Errorf("cloud = %+v", cloud)
	}
	web, _ := imageByRef(res, "example/web", "1.0")
	if !web.InUse || len(web.Projects) != 0 {
		t.Errorf("web = %+v", web)
	}
	old, _ := imageByRef(res, "example/cloud", "29")
	if old.InUse || old.PullRef != "example/cloud:29" {
		t.Errorf("cloud:29 = %+v", old)
	}
	dangling, _ := imageByRef(res, "<none>", "<none>")
	if dangling.Ref != "" || len(dangling.IDs) != 3 || dangling.Update != "na" {
		t.Errorf("dangling = %+v", dangling)
	}
	for _, im := range res.Images {
		if im.Repository == "example/dns" && im.Update != "failed" || im.Repository == "example/cache" && im.Update != "timeout" {
			t.Errorf("update = %+v", im)
		}
	}
	// 받은 목록은 세션 사이에 함께 쓴다. 다시 물어도 OMV에 다시 묻지 않는다.
	n := countCalls(e, "Compose", "getImagesBg")
	other := e.browser()
	wantStatus(t, other.login("totp", "totp"), http.StatusOK)
	getImages(t, b, false)
	if got := countCalls(e, "Compose", "getImagesBg"); got != n {
		t.Errorf("getImagesBg called %d times, want %d", got, n)
	}
	// 새로 고침은 다시 받는다.
	getImages(t, b, true)
	if got := countCalls(e, "Compose", "getImagesBg"); got != n+1 {
		t.Errorf("refresh: getImagesBg called %d times, want %d", got, n+1)
	}

	// 관리자가 아니면 목록도 조작도 쓸 수 없다.
	u := e.browser()
	wantStatus(t, u.login("user", "user"), http.StatusOK)
	wantStatus(t, u.do(http.MethodGet, "/api/addons/container-manager?view=images", nil), http.StatusForbidden)
	if rec := composeAct(u, "image-remove", "example/cloud:29", nil); rec.Code != http.StatusForbidden {
		t.Errorf("user remove = %d", rec.Code)
	}
}

// Docker가 돌지 않으면 OMV는 빈 목록을 준다. 그때는 runtimeStopped로 알리고, Docker가 다시 돌면 이미지가 보인다.
func TestImageListRuntimeStopped(t *testing.T) {
	e, _ := composeEnv(t)
	b := e.browser()
	wantStatus(t, b.login("admin", "admin"), http.StatusOK)
	docker := func(running bool) {
		d := omvfake.DefaultPluginData()
		for i := range d.Services {
			if d.Services[i].Name == "Docker" {
				d.Services[i].Running = running
			}
		}
		e.fake.SetPluginData(d)
	}
	docker(false)
	if res := getImages(t, b, false); !res.RuntimeStopped || len(res.Images) != 0 {
		t.Errorf("stopped = %+v", res)
	}
	docker(true)
	if res := getImages(t, b, true); res.RuntimeStopped || len(res.Images) < 10 {
		t.Errorf("running = %+v", res)
	}
}

// localImages는 로컬 목록이다.
func localImages(t *testing.T, b *browser) api.ComposeImagesResponse {
	t.Helper()
	rec := composeAct(b, "image-list-local", "", nil)
	wantStatus(t, rec, http.StatusOK)
	return decode[api.ComposeImagesResponse](t, rec)
}

// 로컬 목록은 레지스트리 확인을 기다리지 않고, 업데이트 여부를 빼면 OMV 목록과 같다. 삭제 뒤에는 다시 확인하지 않는다.
func TestImageListLocal(t *testing.T) {
	e, _ := composeEnv(t)
	b := e.browser()
	wantStatus(t, b.login("admin", "admin"), http.StatusOK)
	omvList := getImages(t, b, false)

	e, _ = composeEnv(t)
	b = e.browser()
	wantStatus(t, b.login("admin", "admin"), http.StatusOK)
	res := localImages(t, b)
	if !res.Loaded || !res.Local || res.Loading || countCalls(e, "Compose", "getImagesBg") != 0 || len(res.Images) != len(omvList.Images) {
		t.Fatalf("local = %+v", res)
	}
	for i, im := range res.Images {
		want := omvList.Images[i]
		if im.Ref != "" && len(im.Digests) > 0 && im.Update != "checking" || im.Ref == "" && im.Update != "na" {
			t.Errorf("update = %+v", im)
		}
		// docker는 크기를 유효 숫자 셋으로 준다.
		if diff := im.Size - want.Size; diff > want.Size/100 || -diff > want.Size/100 {
			t.Errorf("%s size = %d, want %d", im.Ref, im.Size, want.Size)
		}
		im.Update, im.Size = want.Update, want.Size
		if !reflect.DeepEqual(im, want) {
			t.Errorf("image = %+v, want %+v", im, want)
		}
	}
	checked := getImages(t, b, false)
	if media, _ := imageByRef(checked, "example/media", "10.10"); !checked.Local || media.Update != "available" {
		t.Errorf("checked = %+v", media)
	}
	n := countCalls(e, "Compose", "getImagesBg")
	wantStatus(t, composeAct(b, "image-remove", "example/cloud:29", nil), http.StatusOK)
	after := localImages(t, b)
	if _, ok := imageByRef(after, "example/cloud", "29"); ok {
		t.Error("removed image still listed")
	}
	if media, _ := imageByRef(after, "example/media", "10.10"); media.Update != "available" {
		t.Errorf("status lost after remove: %+v", media)
	}
	if res := getImages(t, b, false); res.Loading || countCalls(e, "Compose", "getImagesBg") != n {
		t.Error("registry checked again after remove")
	}

	wantCode(t, composeAct(b, "image-list-local", "example/web:1.0", nil), http.StatusBadRequest, api.ErrBadRequest)
	u := e.browser()
	wantStatus(t, u.login("user", "user"), http.StatusOK)
	wantStatus(t, composeAct(u, "image-list-local", "", nil), http.StatusForbidden)
}

// 로컬 목록을 받을 수 없으면(Docker 정지, Podman) 오류가 아니고, 목록 요청이 OMV 목록을 받는다.
func TestImageListLocalUnavailable(t *testing.T) {
	e, _ := composeEnv(t)
	b := e.browser()
	wantStatus(t, b.login("admin", "admin"), http.StatusOK)
	if !localImages(t, b).Local {
		t.Fatal("no local list")
	}
	d := omvfake.DefaultPluginData()
	for i := range d.Services {
		if d.Services[i].Name == "Docker" {
			d.Services[i].Running = false
		}
	}
	e.fake.SetPluginData(d)
	wantStatus(t, composeAct(b, "refresh", "", nil), http.StatusNoContent)
	if res := localImages(t, b); res.Local {
		t.Errorf("stopped local = %+v", res)
	}
	if res := getImages(t, b, false); !res.RuntimeStopped || len(res.Images) != 0 {
		t.Errorf("stopped = %+v", res)
	}

	podman := omvfake.DefaultPluginData()
	podman.PodmanImages = true
	e.fake.SetPluginData(podman)
	wantStatus(t, composeAct(b, "refresh", "", nil), http.StatusNoContent)
	if res := localImages(t, b); res.Local {
		t.Errorf("podman local = %+v", res)
	}
	if res := getImages(t, b, true); res.Local || len(res.Images) < 10 {
		t.Errorf("podman = %+v", res)
	}
}

func TestImageRemove(t *testing.T) {
	e, _ := composeEnv(t)
	b := e.browser()
	wantStatus(t, b.login("admin", "admin"), http.StatusOK)

	// 목록을 받기 전에는 어떤 대상도 찾지 못한다.
	wantCode(t, composeAct(b, "image-remove", "example/cloud:29", nil), http.StatusBadRequest, api.ErrBadRequest)
	res := getImages(t, b, false)

	// 형식이 틀리거나 셸 특수 문자가 든 대상, 목록에 없는 대상은 OMV에 보내지 않는다.
	for _, target := range []string{
		"", "example/cloud:29;id", "example/cloud:29 && id", "$(id)", "example/`id`:1", "a|b", "x\ny", "example/cloud:29,example/web:1.0",
		"example/cloud:29<br/>example/web:1.0", "-f", "--force", "example/cloud", "example/none:1", "Example/Cloud:29",
		strings.Repeat("9", 64), "sha256:" + strings.Repeat("9", 64),
	} {
		wantCode(t, composeAct(b, "image-remove", target, nil), http.StatusBadRequest, api.ErrBadRequest)
	}
	if cmds := imageCmds(e); len(cmds) != 0 {
		t.Fatalf("sent %v", cmds)
	}

	removed := composeAct(b, "image-remove", "example/cloud:29", nil)
	wantStatus(t, removed, http.StatusOK)
	if out := decode[api.ComposeOutput](t, removed); !out.OK {
		t.Errorf("remove = %+v", out)
	}
	// 태그 없는 이미지는 id로 지운다. 짧은 id를 보내도 OMV에는 목록의 전체 id를 보낸다.
	dangling, _ := imageByRef(res, "<none>", "<none>")
	wantStatus(t, composeAct(b, "image-remove", strings.TrimPrefix(dangling.IDs[0], "sha256:")[:12], nil), http.StatusOK)
	want := []map[string]string{{"command": "rm", "id": "example/cloud:29"}, {"command": "rm", "id": dangling.IDs[0]}}
	if cmds := imageCmds(e); !slices.EqualFunc(cmds, want, func(a, b map[string]string) bool {
		return a["command"] == b["command"] && a["id"] == b["id"] && len(a) == 2
	}) {
		t.Errorf("sent %v", cmds)
	}
	// 지운 이미지는 다시 받기 전에도 목록에서 빠진다.
	rec := b.do(http.MethodGet, "/api/addons/container-manager?view=images", nil)
	wantStatus(t, rec, http.StatusOK)
	after := decode[api.ComposeImagesResponse](t, rec)
	if _, ok := imageByRef(after, "example/cloud", "29"); ok {
		t.Error("removed image still listed")
	}
	if d, _ := imageByRef(after, "<none>", "<none>"); slices.Contains(d.IDs, dangling.IDs[0]) {
		t.Error("removed id still listed")
	}

	// 컨테이너가 쓰는 이미지는 docker가 거절하고, 그 출력(명령 줄 없이)을 detail로 준다.
	rec = composeAct(b, "image-remove", "example/web:1.0", nil)
	wantCode(t, rec, http.StatusUnprocessableEntity, api.ErrComposeRejected)
	if d := decode[api.ErrorResponse](t, rec).Detail; !strings.HasPrefix(d, "Error response from daemon: conflict") {
		t.Errorf("remove in use detail = %q", d)
	}
}

func TestImageInspect(t *testing.T) {
	e, _ := composeEnv(t)
	b := e.browser()
	wantStatus(t, b.login("admin", "admin"), http.StatusOK)
	getImages(t, b, false)
	n := countCalls(e, "Compose", "getImagesBg")

	rec := composeAct(b, "image-inspect", "example/web:1.0", nil)
	wantStatus(t, rec, http.StatusOK)
	d := decode[api.ComposeImageDetail](t, rec)
	if !d.Parsed || !slices.Equal(d.RepoTags, []string{"example/web:1.0"}) || d.Platform != "linux/amd64" || d.Layers != 3 || d.Raw == "" {
		t.Errorf("detail = %+v", d)
	}
	wantCode(t, composeAct(b, "image-inspect", "example/none:1", nil), http.StatusBadRequest, api.ErrBadRequest)
	wantCode(t, composeAct(b, "image-inspect", "example/web:1.0;id", nil), http.StatusBadRequest, api.ErrBadRequest)
	// 상세 정보는 목록을 바꾸지 않으므로 다시 받지 않는다.
	getImages(t, b, false)
	if got := countCalls(e, "Compose", "getImagesBg"); got != n {
		t.Errorf("getImagesBg called %d times after inspect, want %d", got, n)
	}
}

func TestImagePullJob(t *testing.T) {
	e, _ := composeEnv(t)
	b := e.browser()
	wantStatus(t, b.login("admin", "admin"), http.StatusOK)
	before := getImages(t, b, false)
	oldMedia, _ := imageByRef(before, "example/media", "10.10")

	rec := composeAct(b, "image-pull", "", api.ComposeImagePullInput{Refs: []string{"example/media:10.10", "example/web:1.0"}})
	wantStatus(t, rec, http.StatusOK)
	id := decode[api.ComposeJobStarted](t, rec).JobID
	text, state := readOutput(t, b, id)
	if state != api.JobSucceeded {
		t.Errorf("state = %s", state)
	}
	for _, want := range []string{"==> example/media:10.10: docker image pull\n", "Downloaded newer image for example/media:10.10",
		"\n==> example/web:1.0: docker image pull\n", "Image is up to date for example/web:1.0"} {
		if !strings.Contains(text, want) {
			t.Errorf("output lacks %q:\n%s", want, text)
		}
	}
	waitUntil(t, "result", func() bool { return getJobs(t, b).Current == nil })
	r := getJobs(t, b).Recent[0]
	if r.Kind != api.JobImagePull || r.Command != "pull" || r.State != api.JobSucceeded || len(r.Steps) != 2 || r.Steps[0].Label != "example/media:10.10" {
		t.Errorf("result = %+v", r)
	}
	n := jobNotice(decode[api.NotificationsResponse](t, b.do(http.MethodGet, "/api/notifications", nil)).Notices)
	if n == nil || n.Code != api.NoticeJobSucceeded || n.Job.Kind != api.JobImagePull || !slices.Equal(n.Items, []string{"example/media:10.10", "example/web:1.0"}) ||
		n.Action == nil || n.Action.App != "container-manager" {
		t.Errorf("notice = %+v", n)
	}
	want := []map[string]string{{"command": "pull", "id": "example/media:10.10"}, {"command": "pull", "id": "example/web:1.0"}}
	if cmds := imageCmds(e); !slices.EqualFunc(cmds, want, func(a, b map[string]string) bool {
		return a["command"] == b["command"] && a["id"] == b["id"] && len(a) == 2
	}) {
		t.Errorf("sent %v", cmds)
	}
	// 받은 뒤 새로 고친 목록: 태그는 새 이미지로 가고, media 프로젝트는 다시 올릴 때까지 예전 이미지를 쓴다.
	after := getImages(t, b, true)
	media, _ := imageByRef(after, "example/media", "10.10")
	if media.Update != "current" || media.InUse || slices.Equal(media.IDs, oldMedia.IDs) {
		t.Errorf("media = %+v", media)
	}
	dangling, _ := imageByRef(after, "<none>", "<none>")
	if !slices.Contains(dangling.IDs, oldMedia.IDs[0]) || !slices.Equal(dangling.Projects, []string{"media"}) {
		t.Errorf("dangling = %+v", dangling)
	}
}

func TestImagePullFailure(t *testing.T) {
	e, _ := composeEnv(t)
	b := e.browser()
	wantStatus(t, b.login("admin", "admin"), http.StatusOK)

	rec := composeAct(b, "image-pull", "", api.ComposeImagePullInput{Refs: []string{"example/missing:1.0", "registry.example.com:5000/team/tool:1.2"}})
	wantStatus(t, rec, http.StatusOK)
	id := decode[api.ComposeJobStarted](t, rec).JobID
	text, state := readOutput(t, b, id)
	// 실패한 이미지의 docker 출력은 OMV가 오류를 먼저 던져 읽을 수 없다(omvfake pullImages). 머리 줄과 받은 이미지의
	// 출력만 남는다.
	if state != api.JobFailed || strings.Contains(text, "manifest for") ||
		!strings.Contains(text, "==> example/missing:1.0: docker image pull") || !strings.Contains(text, "team/tool:1.2") {
		t.Errorf("state = %s, output:\n%s", state, text)
	}
	waitUntil(t, "result", func() bool { return getJobs(t, b).Current == nil })
	r := getJobs(t, b).Recent[0]
	var steps []string
	for _, s := range r.Steps {
		steps = append(steps, s.Label+":"+s.State+":"+s.Code)
	}
	if r.Code != api.JobCodeImagePullFailed || !slices.Equal(steps, []string{"example/missing:1.0:failed:image_pull_failed", "registry.example.com:5000/team/tool:1.2:succeeded:"}) {
		t.Errorf("result = %+v, steps %v", r, steps)
	}
	n := jobNotice(decode[api.NotificationsResponse](t, b.do(http.MethodGet, "/api/notifications", nil)).Notices)
	if n == nil || n.Code != api.NoticeJobFailed || n.Job.Code != api.JobCodeImagePullFailed || !slices.Equal(n.Items, []string{"example/missing:1.0"}) {
		t.Errorf("notice = %+v", n)
	}
}

func TestImagePullRejects(t *testing.T) {
	e, _ := composeEnv(t)
	b := e.browser()
	wantStatus(t, b.login("admin", "admin"), http.StatusOK)
	many := make([]string, jobs.MaxSteps+1)
	for i := range many {
		many[i] = "example/app:" + strings.Repeat("v", i+1)
	}
	for _, refs := range [][]string{
		nil, {}, {"Example/Web:1"}, {"example/web:1.0;id"}, {"example/web:1.0 && id"}, {"$(id)"}, {"`id`"}, {"a|b"}, {"a&b"}, {"a b"}, {"a\nb"},
		{"example/web:1.0,example/db:16"}, {"example/web:1.0<br/>x"}, {"-q"}, {"example/web:1.0", "example/web:1.0"}, many,
	} {
		wantCode(t, composeAct(b, "image-pull", "", api.ComposeImagePullInput{Refs: refs}), http.StatusBadRequest, api.ErrBadRequest)
	}
	wantCode(t, composeAct(b, "image-pull", "example/web:1.0", api.ComposeImagePullInput{Refs: []string{"example/web:1.0"}}), http.StatusBadRequest, api.ErrBadRequest)
	wantCode(t, composeAct(b, "image-pull", "", map[string]any{"refs": []string{"example/web:1.0"}, "extra": true}), http.StatusBadRequest, api.ErrBadRequest)
	if cmds := imageCmds(e); len(cmds) != 0 {
		t.Errorf("sent %v", cmds)
	}
}

func TestImagePruneAndBusy(t *testing.T) {
	e, _ := composeEnv(t)
	b := e.browser()
	wantStatus(t, b.login("admin", "admin"), http.StatusOK)
	getImages(t, b, false)

	for _, target := range []string{"", "everything", "image prune", "all;id"} {
		wantCode(t, composeAct(b, "image-prune", target, nil), http.StatusBadRequest, api.ErrBadRequest)
	}
	clears := countCalls(e, "Compose", "clearCacheFiles")
	rec := composeAct(b, "image-prune", "dangling", nil)
	wantStatus(t, rec, http.StatusOK)
	out := decode[api.ComposeOutput](t, rec)
	if !out.OK || !strings.Contains(out.Output, "Total reclaimed space") {
		t.Errorf("prune = %+v", out)
	}
	// doPrune은 명령 전에만 OMV 캐시를 비우므로, 지우는 동안 받은 목록이 남지 않게 끝난 뒤 한 번 더 비운다.
	if countCalls(e, "Compose", "clearCacheFiles") != clears+1 {
		t.Error("OMV cache not cleared after prune")
	}
	lastPrune, lastClear := -1, -1
	for i, c := range e.fake.Calls() {
		switch {
		case c.Service == "Compose" && c.Method == "doPrune":
			lastPrune = i
		case c.Service == "Compose" && c.Method == "clearCacheFiles":
			lastClear = i
		}
	}
	if lastClear < lastPrune {
		t.Errorf("clearCacheFiles at %d before doPrune at %d", lastClear, lastPrune)
	}
	// 지운 이미지는 다시 받기 전에도 목록에서 빠진다.
	rec = b.do(http.MethodGet, "/api/addons/container-manager?view=images", nil)
	if _, ok := imageByRef(decode[api.ComposeImagesResponse](t, rec), "<none>", "<none>"); ok {
		t.Error("dangling images still listed")
	}
	wantStatus(t, composeAct(b, "image-prune", "all", nil), http.StatusOK)
	var sent []string
	for _, c := range e.fake.Calls() {
		if c.Service == "Compose" && c.Method == "doPrune" {
			sent = append(sent, string(c.Params))
		}
	}
	if !slices.Equal(sent, []string{`{"command":"image prune"}`, `{"command":"image prune --all"}`}) {
		t.Errorf("doPrune params = %v", sent)
	}
	for _, im := range getImages(t, b, false).Images {
		if !im.InUse {
			t.Errorf("unused image left: %+v", im)
		}
	}

	// 서버 작업이 도는 동안 이미지 상태를 바꾸는 조작은 거절한다.
	e.fake.SetBgPolls(100000)
	wantStatus(t, composeAct(b, "image-pull", "", api.ComposeImagePullInput{Refs: []string{"example/web:1.0"}}), http.StatusOK)
	wantCode(t, composeAct(b, "image-remove", "example/web:1.0", nil), http.StatusConflict, api.ErrJobBusy)
	wantCode(t, composeAct(b, "image-prune", "dangling", nil), http.StatusConflict, api.ErrJobBusy)
	wantCode(t, composeAct(b, "image-pull", "", api.ComposeImagePullInput{Refs: []string{"example/db:16"}}), http.StatusConflict, api.ErrJobBusy)
	e.fake.DropBg()
	waitUntil(t, "job end", func() bool { return getJobs(t, b).Current == nil })
}
