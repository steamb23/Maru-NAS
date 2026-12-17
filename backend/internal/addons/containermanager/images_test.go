package containermanager

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"maru/backend/internal/addons"
	"maru/backend/internal/api"
)

// imagesList는 Compose.getImages 응답의 합성 값이다(compose.inc 8.2). 태그 없는 이미지는 OMV가 한 행으로 합친다.
const imagesList = `{"total": 5, "data": [
  {"id": "sha256:1111111111111111111111111111111111111111111111111111111111111111", "ids": "sha256:1111111111111111111111111111111111111111111111111111111111111111",
   "ref": "example/web:1.0", "pullref": "example/web:1.0", "repo": "example/web", "tag": "1.0",
   "createat": "2026-11-02 09:14:00 +0000 UTC", "createsince": "4 weeks ago", "size": 57671680,
   "digest": "sha256:aaaa000000000000000000000000000000000000000000000000000000000000", "status": "AVAILABLE",
   "virtualsize": 57671680, "inuse": true, "projects": "web,media"},
  {"id": "sha256:2222222222222222222222222222222222222222222222222222222222222222<br/>sha256:3333333333333333333333333333333333333333333333333333333333333333",
   "ids": "sha256:2222222222222222222222222222222222222222222222222222222222222222,sha256:3333333333333333333333333333333333333333333333333333333333333333",
   "ref": "sha256:2222222222222222222222222222222222222222222222222222222222222222,sha256:3333333333333333333333333333333333333333333333333333333333333333",
   "pullref": "", "repo": "<none>", "tag": "<none>", "createat": "2026-10-01 00:00:00 +0000 UTC", "size": 1048576,
   "digest": "<none>", "status": "NA", "inuse": false, "projects": ""},
  {"id": "sha256:4444444444444444444444444444444444444444444444444444444444444444", "ids": "sha256:4444444444444444444444444444444444444444444444444444444444444444",
   "ref": "sha256:4444444444444444444444444444444444444444444444444444444444444444",
   "pullref": "example/media@sha256:bbbb000000000000000000000000000000000000000000000000000000000000",
   "repo": "example/media", "tag": "<none>", "createat": "bad", "size": 3,
   "digest": "sha256:bbbb000000000000000000000000000000000000000000000000000000000000", "status": "NA", "inuse": true, "projects": ""},
  {"id": "sha256:5555555555555555555555555555555555555555555555555555555555555555", "ids": "sha256:5555555555555555555555555555555555555555555555555555555555555555",
   "ref": "registry.example.com:5000/team/tool:1.2", "pullref": "registry.example.com:5000/team/tool:1.2",
   "repo": "registry.example.com:5000/team/tool", "tag": "1.2", "createat": "2026-09-01 12:00:00 +0000 UTC", "size": 10,
   "digest": "sha256:cccc000000000000000000000000000000000000000000000000000000000000", "status": "TIMEOUT", "inuse": false, "projects": ""},
  {"id": "not-an-id; rm -rf /", "repo": "<none>", "tag": "<none>", "status": "NA"}
]}`

// legacyImages는 ref·pullref·ids·projects가 없는 옛 플러그인의 행이다. id는 "<br>"로, 크기는 단위 문자열로 온다.
const legacyImages = `{"total": 2, "data": [
  {"id": "sha256:6666666666666666666666666666666666666666666666666666666666666666", "repo": "example/db", "tag": "16",
   "createat": "2026-08-01 10:00:00 +0000 UTC", "size": "438MB", "digest": "sha256:dddd000000000000000000000000000000000000000000000000000000000000",
   "status": "CURRENT", "inuse": "1"},
  {"id": "sha256:7777777777777777777777777777777777777777777777777777777777777777<br>sha256:8888888888888888888888888888888888888888888888888888888888888888",
   "repo": "example/old", "tag": "<none>", "createat": 1767225600, "size": 12.5,
   "digest": "sha256:eeee000000000000000000000000000000000000000000000000000000000000<br/>sha256:ffff000000000000000000000000000000000000000000000000000000000000",
   "status": "weird", "inuse": false}
]}`

func id64(c string) string { return "sha256:" + strings.Repeat(c, 64) }

func TestParseImages(t *testing.T) {
	got, err := ParseImages([]byte(imagesList))
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 4 {
		t.Fatalf("images = %+v", got)
	}
	// 저장소, 태그 순서다. 형식이 맞지 않는 id만 있는 행은 버린다.
	order := []string{got[0].Repository, got[1].Repository, got[2].Repository, got[3].Repository}
	if want := []string{"<none>", "example/media", "example/web", "registry.example.com:5000/team/tool"}; !reflect.DeepEqual(order, want) {
		t.Errorf("order = %v", order)
	}
	dangling, media, web, tool := got[0], got[1], got[2], got[3]
	want := api.ComposeImage{
		Repository: "example/web", Tag: "1.0", Ref: "example/web:1.0", PullRef: "example/web:1.0",
		IDs: []string{id64("1")}, Digests: []string{"sha256:aaaa" + strings.Repeat("0", 60)},
		InUse: true, Projects: []string{"media", "web"}, Update: "available", Size: 57671680, Created: "2026-11-02T09:14:00Z",
	}
	if !reflect.DeepEqual(web, want) {
		t.Errorf("web = %+v", web)
	}
	if dangling.Ref != "" || dangling.PullRef != "" || !reflect.DeepEqual(dangling.IDs, []string{id64("2"), id64("3")}) ||
		len(dangling.Digests) != 0 || dangling.Update != "na" || dangling.InUse {
		t.Errorf("dangling = %+v", dangling)
	}
	if media.Ref != "" || media.PullRef != "example/media@sha256:bbbb"+strings.Repeat("0", 60) || media.Created != "" || !media.InUse || len(media.Projects) != 0 {
		t.Errorf("media = %+v", media)
	}
	if tool.Ref != "registry.example.com:5000/team/tool:1.2" || tool.Update != "timeout" {
		t.Errorf("tool = %+v", tool)
	}
}

func TestParseImagesLegacy(t *testing.T) {
	got, err := ParseImages([]byte(legacyImages))
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 {
		t.Fatalf("images = %+v", got)
	}
	db, old := got[0], got[1]
	if db.Ref != "example/db:16" || db.PullRef != "example/db:16" || !db.InUse || db.Size != 438_000_000 || db.Update != "current" ||
		!reflect.DeepEqual(db.Projects, []string{}) {
		t.Errorf("db = %+v", db)
	}
	// digest가 둘이면 어느 것으로 받을지 모르므로 받을 수 없다.
	if old.Ref != "" || old.PullRef != "" || len(old.IDs) != 2 || len(old.Digests) != 2 || old.Update != "na" ||
		old.Created != "2026-01-01T00:00:00Z" || old.Size != 12 {
		t.Errorf("old = %+v", old)
	}
	if _, err := ParseImages([]byte(`<html>`)); err == nil {
		t.Error("garbage parsed")
	}
}

// 같은 저장소:태그의 행(옛 플러그인의 태그 없는 이미지)은 한 행으로 합친다. 화면은 저장소:태그를 행의 키로 쓴다.
func TestParseImagesMerge(t *testing.T) {
	raw := `{"total": 4, "data": [
  {"id": "` + id64("a") + `", "repo": "example/web", "tag": "<none>", "size": 10, "inuse": false, "status": "NA",
   "createat": "2026-01-01 00:00:00 +0000 UTC", "digest": "example/web@` + "sha256:" + strings.Repeat("1", 64) + `"},
  {"id": "` + id64("b") + `", "repo": "example/web", "tag": "<none>", "size": 20, "inuse": true, "projects": "web", "status": "NA",
   "createat": "2026-02-01 00:00:00 +0000 UTC", "digest": "sha256:` + strings.Repeat("2", 64) + `"},
  {"id": "` + id64("c") + `", "repo": "", "tag": "", "size": 1, "inuse": false},
  {"id": "` + id64("d") + `", "repo": "<none>", "tag": "<none>", "size": 2, "inuse": false}
]}`
	got, err := ParseImages([]byte(raw))
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 {
		t.Fatalf("images = %+v", got)
	}
	none, web := got[0], got[1]
	// 크기는 OMV getImages처럼 가장 큰 값이다(합치지 않는다).
	if !reflect.DeepEqual(none.IDs, []string{id64("c"), id64("d")}) || none.Size != 2 || none.InUse {
		t.Errorf("none = %+v", none)
	}
	if !reflect.DeepEqual(web.IDs, []string{id64("a"), id64("b")}) || web.Size != 20 || !web.InUse ||
		!reflect.DeepEqual(web.Projects, []string{"web"}) || web.Created != "2026-02-01T00:00:00Z" || web.PullRef != "" || web.Ref != "" {
		t.Errorf("web = %+v", web)
	}
}

func TestReferences(t *testing.T) {
	good := []string{
		"nginx", "nginx:1.27", "example/web:1.0", "library/redis:7-alpine", "ghcr.io/owner/app:v1.2.3",
		"registry.example.com:5000/team/tool:1.2", "localhost:5000/a_b/c__d/e-f:latest", "example/media@sha256:" + strings.Repeat("b", 64),
		"example/web:1.0@sha256:" + strings.Repeat("c", 64), "a" + strings.Repeat("b", 200),
	}
	for _, s := range good {
		if !validReference(s) {
			t.Errorf("validReference(%q) = false", s)
		}
	}
	bad := []string{
		"", "Nginx", "example/Web:1", "-v", "--help", "web:", ":1", "web:1:2", "web@sha256:abc", "web:-x", "/web", "web/",
		"a,b", "web:1<br/>other", "web;rm", "web$(id)", "web`id`", "web|cat", "web&", "web 1", "web\n1", "web:1\x00",
		"ex..ample/web", "web:" + strings.Repeat("t", 129), strings.Repeat("a", 256),
	}
	for _, s := range bad {
		if validReference(s) {
			t.Errorf("validReference(%q) = true", s)
		}
	}
	if r, ok := parseReference("registry.example.com:5000/team/tool:1.2"); !ok || r.Name != "registry.example.com:5000/team/tool" || r.Tag != "1.2" {
		t.Errorf("parse = %+v, %v", r, ok)
	}
	for _, s := range []string{id64("a"), strings.Repeat("a", 12), "sha256:" + strings.Repeat("0", 12)} {
		if !validImageID(s) {
			t.Errorf("validImageID(%q) = false", s)
		}
	}
	for _, s := range []string{"", strings.Repeat("a", 11), "sha256:" + strings.Repeat("A", 64), "sha512:" + strings.Repeat("a", 64), id64("a") + ",x"} {
		if validImageID(s) {
			t.Errorf("validImageID(%q) = true", s)
		}
	}
}

func TestPrunedImages(t *testing.T) {
	out := "Deleted Images:\nuntagged: example/cloud:29\nuntagged: example/cloud@sha256:" + strings.Repeat("a", 64) +
		"\ndeleted: " + id64("1") + "\nDeleted: " + id64("2") + "\nuntagged: bad;name\n\nTotal reclaimed space: 1.2GB\n"
	refs, ids := prunedImages(out)
	if !reflect.DeepEqual(refs, []string{"example/cloud:29"}) || !reflect.DeepEqual(ids, []string{id64("1"), id64("2")}) {
		t.Errorf("refs = %v, ids = %v", refs, ids)
	}
}

func TestParseImageInspect(t *testing.T) {
	text := "docker image inspect 'example/web:1.0'\n\n" + `[{"Id": "` + id64("1") + `", "RepoTags": ["example/web:1.0"],
	"RepoDigests": ["example/web@sha256:` + strings.Repeat("a", 64) + `"], "Created": "2026-11-02T09:14:00.123Z",
	"Os": "linux", "Architecture": "arm64", "Variant": "v8", "Size": 1234,
	"Config": {"User": "1000", "Env": ["PATH=/bin", "TOKEN=fake-not-real"], "Cmd": ["/init", "--serve"], "Entrypoint": null,
	"WorkingDir": "/app", "ExposedPorts": {"8080/tcp": {}, "53/udp": {}}, "Volumes": {"/config": {}}, "Labels": {"b": "2", "a": "1"}},
	"RootFS": {"Type": "layers", "Layers": ["sha256:1", "sha256:2"]}}]`
	d := ParseImageInspect(text, false)
	if !d.Parsed || d.ID != id64("1") || d.Platform != "linux/arm64/v8" || d.Created != "2026-11-02T09:14:00Z" || d.Layers != 2 ||
		d.Command != "/init --serve" || d.Entrypoint != "" || !reflect.DeepEqual(d.Ports, []string{"53/udp", "8080/tcp"}) ||
		!reflect.DeepEqual(d.Volumes, []string{"/config"}) || d.Labels[0].Name != "a" || len(d.Env) != 2 {
		t.Errorf("detail = %+v", d)
	}
	if d := ParseImageInspect(text, true); d.Parsed || d.Raw == "" {
		t.Errorf("cut detail = %+v", d)
	}
}

// stubImages는 Compose.getImagesBg와 Exec.getOutput, Services.getStatus를 흉내 낸다. release를 닫기 전까지 받기가 끝나지
// 않는다(값을 하나 보낼 때마다 출력 읽기 하나가 끝난다). stopped면 Docker가 정지됨이다.
type stubImages struct {
	mu       sync.Mutex
	starts   int
	statuses int
	release  chan struct{}
	body     string
	fail     error
	stopped  bool
}

func (s *stubImages) Call(ctx context.Context, service, method string, params any) (json.RawMessage, error) {
	switch service + "." + method {
	case "Compose.getImagesBg":
		s.mu.Lock()
		s.starts++
		s.mu.Unlock()
		return json.RawMessage(`"/tmp/bgstatusImages"`), nil
	case "Services.getStatus":
		s.mu.Lock()
		defer s.mu.Unlock()
		s.statuses++
		return json.Marshal(map[string]any{"total": 1, "data": []map[string]any{{"name": "Docker", "enabled": true, "running": !s.stopped}}})
	case "Exec.getOutput":
		select {
		case <-s.release:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		if s.fail != nil {
			return nil, s.fail
		}
		out, _ := json.Marshal(map[string]any{"filename": "/tmp/bgstatusImages", "pos": len(s.body), "output": s.body, "pendingOutput": false, "running": false})
		return out, nil
	}
	return nil, errors.New("unexpected " + service + "." + method)
}

func (s *stubImages) count() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.starts
}

func (s *stubImages) statusCount() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.statuses
}

// set은 다음 받기의 결과를 바꾼다.
func (s *stubImages) set(body string, fail error, stopped bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.body, s.fail, s.stopped = body, fail, stopped
}

// testClock은 테스트가 옮기는 시계다(받기 고루틴도 읽는다).
type testClock struct {
	mu  sync.Mutex
	now time.Time
}

func newTestClock() *testClock {
	return &testClock{now: time.Date(2026, 11, 30, 9, 0, 0, 0, time.UTC)}
}

func (c *testClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *testClock) Add(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
}

// waitIdle은 받는 중인 받기가 끝날 때까지 기다린다.
func waitIdle(t *testing.T, l *imageList) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		l.mu.Lock()
		busy := l.inflight != nil
		l.mu.Unlock()
		if !busy {
			return
		}
		if time.Now().After(deadline) {
			t.Fatal("load did not end")
		}
		time.Sleep(time.Millisecond)
	}
}

func TestImageListLoading(t *testing.T) {
	rpc := &stubImages{release: make(chan struct{}), body: imagesList}
	l := newImageList(time.Millisecond)
	l.Wait = 20 * time.Millisecond
	ctx := context.Background()

	// 처음에는 목록이 없고 받는 중이다.
	res, err := l.Fetch(ctx, rpc, false)
	if err != nil || res.Loaded || !res.Loading || res.LoadingSince == "" || len(res.Images) != 0 {
		t.Fatalf("first = %+v, %v", res, err)
	}
	// 받는 중에 다시 물어도 받기는 하나다.
	if res, _ := l.Fetch(ctx, rpc, true); !res.Loading || rpc.count() != 1 {
		t.Fatalf("second = %+v, starts %d", res, rpc.count())
	}
	if _, ok := l.find("example/web:1.0"); ok {
		t.Error("found an image before the list loaded")
	}
	close(rpc.release)
	deadline := time.Now().Add(5 * time.Second)
	for {
		res, err = l.Fetch(ctx, rpc, false)
		if err == nil && res.Loaded && !res.Loading {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("not loaded: %+v, %v", res, err)
		}
		time.Sleep(5 * time.Millisecond)
	}
	if len(res.Images) != 4 || rpc.count() != 1 {
		t.Fatalf("loaded = %d images, starts %d", len(res.Images), rpc.count())
	}

	// 받은 목록에서 대상을 찾는다. 짧은 id도 하나에만 맞으면 목록의 전체 id다.
	if got, ok := l.find("example/web:1.0"); !ok || got != "example/web:1.0" {
		t.Errorf("find ref = %q, %v", got, ok)
	}
	if got, ok := l.find(strings.Repeat("2", 12)); !ok || got != id64("2") {
		t.Errorf("find short id = %q, %v", got, ok)
	}
	for _, missing := range []string{"example/web:2.0", strings.Repeat("9", 12)} {
		if _, ok := l.find(missing); ok {
			t.Errorf("found %q", missing)
		}
	}

	// 지운 이미지는 바로 빠지고, Invalidate 뒤의 요청은 그 목록을 주면서 다시 받는다.
	rpc.release = make(chan struct{})
	l.forget([]string{"example/web:1.0"}, []string{id64("2")})
	l.Invalidate()
	res, err = l.Fetch(ctx, rpc, false)
	if err != nil || !res.Loaded || !res.Loading || len(res.Images) != 3 || rpc.count() != 2 {
		t.Fatalf("after invalidate = %+v, %v, starts %d", res, err, rpc.count())
	}
	defer close(rpc.release)
	for _, im := range res.Images {
		if im.Ref == "example/web:1.0" || (im.Repository == "<none>" && !reflect.DeepEqual(im.IDs, []string{id64("3")})) {
			t.Errorf("not forgotten: %+v", im)
		}
	}
}

// 받는 동안 조작이 이어져도 받기는 겹치지 않는다. 그 결과는 버리고 끝난 뒤의 요청이 한 번 다시 받는다.
func TestImageListSingleLoad(t *testing.T) {
	rpc := &stubImages{release: make(chan struct{}), body: imagesList}
	l := newImageList(time.Millisecond)
	l.Wait = time.Millisecond
	ctx := context.Background()
	for range 5 {
		l.Fetch(ctx, rpc, false)
		l.Invalidate()
	}
	if rpc.count() != 1 {
		t.Fatalf("starts = %d during one load", rpc.count())
	}
	close(rpc.release)
	l.Wait = time.Second
	deadline := time.Now().Add(5 * time.Second)
	for {
		res, err := l.Fetch(ctx, rpc, false)
		if err == nil && res.Loaded && !res.Loading {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("not loaded: %+v, %v", res, err)
		}
	}
	// 그 결과는 받는 동안의 조작 전 것이므로 다음 요청이 한 번만 다시 받는다.
	l.Fetch(ctx, rpc, false)
	l.Fetch(ctx, rpc, false)
	if rpc.count() != 2 {
		t.Errorf("starts = %d, want 2", rpc.count())
	}
}

func TestImageListFailure(t *testing.T) {
	rpc := &stubImages{release: make(chan struct{}), fail: errors.New("omv down")}
	close(rpc.release)
	l := newImageList(time.Millisecond)
	l.Wait = time.Second
	if _, err := l.Fetch(context.Background(), rpc, false); err == nil {
		t.Fatal("failure not reported")
	}
	// 받아 둔 목록이 있으면 실패는 로그에만 남기고 그 목록을 준다(다른 세션이 시작한 받기가 실패해도 같다).
	images, _ := ParseImages([]byte(imagesList))
	l.mu.Lock()
	l.images, l.ok, l.at = images, true, time.Now().Add(-time.Hour)
	l.mu.Unlock()
	res, err := l.Fetch(context.Background(), rpc, false)
	if err != nil || !res.Loaded || res.Loading || len(res.Images) != len(images) || rpc.count() != 2 {
		t.Fatalf("with list = %+v, %v, starts %d", res, err, rpc.count())
	}
}

// 목록이 없을 때 요청이 기다리지 않는 사이에 받기가 실패해도 다음 요청이 그 오류를 받는다. RetryAfter 동안은 새로 받지
// 않고(같은 실패를 되풀이하지 않게), 그 뒤의 요청이나 새로 고침, 조작 뒤의 요청이 다시 받는다.
func TestImageListSlowFailure(t *testing.T) {
	rpc := &stubImages{release: make(chan struct{}), fail: errors.New("bg process died")}
	clock := newTestClock()
	l := newImageList(time.Millisecond)
	l.Now = clock.Now
	l.Wait = 20 * time.Millisecond
	ctx := context.Background()

	if res, err := l.Fetch(ctx, rpc, false); err != nil || !res.Loading {
		t.Fatalf("first = %+v, %v", res, err)
	}
	// 기다리는 요청이 없을 때 받기가 실패한다. 다음 요청들(다른 세션 포함)은 새로 받지 않고 그 오류를 받는다.
	rpc.release <- struct{}{}
	waitIdle(t, l)
	for i := range 2 {
		if res, err := l.Fetch(ctx, rpc, false); err == nil || rpc.count() != 1 {
			t.Fatalf("fetch %d after failure = %+v, %v, starts %d", i, res, err, rpc.count())
		}
	}
	// 다시 묻는 간격(화면은 실패한 뒤 10초)이 지나면 그 요청이 새로 받는다.
	clock.Add(l.RetryAfter)
	if res, err := l.Fetch(ctx, rpc, false); err != nil || !res.Loading || rpc.count() != 2 {
		t.Fatalf("retry = %+v, %v, starts %d", res, err, rpc.count())
	}

	// 새로 고침은 간격 안에도 새로 받는다.
	rpc.release <- struct{}{}
	waitIdle(t, l)
	if _, err := l.Fetch(ctx, rpc, false); err == nil {
		t.Fatal("second failure not reported")
	}
	if res, err := l.Fetch(ctx, rpc, true); err != nil || !res.Loading || rpc.count() != 3 {
		t.Fatalf("refresh = %+v, %v, starts %d", res, err, rpc.count())
	}
	// 조작 뒤(Invalidate)의 요청도 새로 받는다.
	rpc.release <- struct{}{}
	waitIdle(t, l)
	l.Invalidate()
	if res, err := l.Fetch(ctx, rpc, false); err != nil || !res.Loading || rpc.count() != 4 {
		t.Fatalf("after invalidate = %+v, %v, starts %d", res, err, rpc.count())
	}

	// 받으면 오류는 남지 않는다.
	rpc.set(imagesList, nil, false)
	rpc.release <- struct{}{}
	waitIdle(t, l)
	res, err := l.Fetch(ctx, rpc, false)
	if err != nil || !res.Loaded || res.Loading || len(res.Images) != 4 || rpc.count() != 4 {
		t.Fatalf("loaded = %+v, %v, starts %d", res, err, rpc.count())
	}
}

// Docker가 돌지 않아 빈 목록을 받으면 runtimeStopped로 알리고, 그 목록은 짧게만(StoppedTTL) 쓴다. 이미지가 있으면 Docker
// 상태를 묻지 않는다.
func TestImageListRuntimeStopped(t *testing.T) {
	rpc := &stubImages{release: make(chan struct{}), body: `{"total": 0, "data": []}`, stopped: true}
	close(rpc.release)
	clock := newTestClock()
	l := newImageList(time.Millisecond)
	l.Now = clock.Now
	l.Wait = 5 * time.Second
	ctx := context.Background()

	res, err := l.Fetch(ctx, rpc, false)
	if err != nil || !res.Loaded || res.Loading || !res.RuntimeStopped || len(res.Images) != 0 || rpc.statusCount() != 1 {
		t.Fatalf("stopped = %+v, %v, status calls %d", res, err, rpc.statusCount())
	}
	clock.Add(l.StoppedTTL - time.Second)
	if res, _ := l.Fetch(ctx, rpc, false); !res.RuntimeStopped || rpc.count() != 1 {
		t.Fatalf("within stopped TTL = %+v, starts %d", res, rpc.count())
	}
	// StoppedTTL이 지나면(TTL 안이어도) 다시 받는다. Docker가 돌고 이미지가 있다.
	clock.Add(time.Second)
	rpc.set(imagesList, nil, false)
	res, err = l.Fetch(ctx, rpc, false)
	if err != nil || !res.Loaded || res.Loading || res.RuntimeStopped || len(res.Images) != 4 || rpc.count() != 2 || rpc.statusCount() != 1 {
		t.Fatalf("running = %+v, %v, starts %d, status calls %d", res, err, rpc.count(), rpc.statusCount())
	}
	// 이미지가 있는 목록은 TTL 동안 쓴다.
	clock.Add(l.StoppedTTL)
	if l.Fetch(ctx, rpc, false); rpc.count() != 2 {
		t.Fatalf("starts = %d within TTL", rpc.count())
	}

	// Docker가 돌면서 이미지가 없으면 runtimeStopped가 아니고 TTL 동안 쓴다.
	rpc.set(`{"total": 0, "data": []}`, nil, false)
	l.Invalidate()
	res, err = l.Fetch(ctx, rpc, false)
	if err != nil || !res.Loaded || res.RuntimeStopped || len(res.Images) != 0 || rpc.count() != 3 || rpc.statusCount() != 2 {
		t.Fatalf("empty = %+v, %v, starts %d, status calls %d", res, err, rpc.count(), rpc.statusCount())
	}
	clock.Add(l.StoppedTTL)
	if l.Fetch(ctx, rpc, false); rpc.count() != 3 {
		t.Fatalf("starts = %d for an empty running list", rpc.count())
	}
}

// 받아 둔 목록이 있는 상태에서 받는 중에 조작(Invalidate)이 있으면, 그 받기를 기다리던 요청은 끝난 결과를 버리고 새 받기를
// 시작해 받는 중으로 답한다(화면이 받는 동안의 짧은 주기로 다시 묻게). 낡은 결과는 목록을 바꾸지 않는다.
func TestImageListInvalidateDuringLoad(t *testing.T) {
	// release에 값을 하나 보낼 때마다 받기 하나가 끝난다(닫지 않는다).
	rpc := &stubImages{release: make(chan struct{}), body: imagesList}
	l := newImageList(time.Millisecond)
	l.Wait = time.Second
	old, _ := ParseImages([]byte(imagesList))
	old = old[:1]
	// 받아 둔 목록이 TTL을 지났다.
	l.images, l.ok, l.at = old, true, time.Now().Add(-time.Hour)
	ctx := context.Background()

	type result struct {
		res api.ComposeImagesResponse
		err error
	}
	got := make(chan result, 1)
	go func() {
		res, err := l.Fetch(ctx, rpc, false)
		got <- result{res, err}
	}()
	deadline := time.Now().Add(5 * time.Second)
	for rpc.count() != 1 {
		if time.Now().After(deadline) {
			t.Fatal("load not started")
		}
		time.Sleep(time.Millisecond)
	}
	l.Invalidate()
	// 첫 받기만 끝낸다. 기다리던 요청이 새 받기를 시작하고 받는 중으로 답한다(새 받기는 끝나지 않은 채다).
	rpc.release <- struct{}{}
	r := <-got
	if r.err != nil || !r.res.Loaded || !r.res.Loading || r.res.LoadingSince == "" {
		t.Fatalf("after invalidate = %+v, %v", r.res, r.err)
	}
	if !reflect.DeepEqual(r.res.Images, old) {
		t.Errorf("stale result replaced the list: %d images", len(r.res.Images))
	}
	for rpc.count() != 2 {
		if time.Now().After(deadline) {
			t.Fatalf("new load not started: starts %d", rpc.count())
		}
		time.Sleep(time.Millisecond)
	}
	// 받는 중에 다시 물어도 받기는 하나다.
	l.Wait = 20 * time.Millisecond
	if res, _ := l.Fetch(ctx, rpc, false); !res.Loading || rpc.count() != 2 {
		t.Fatalf("while reloading = %+v, starts %d", res, rpc.count())
	}

	// 새 받기가 끝나면 새 목록이다.
	rpc.release <- struct{}{}
	for {
		res, err := l.Fetch(ctx, rpc, false)
		if err == nil && res.Loaded && !res.Loading {
			if len(res.Images) != 4 || rpc.count() != 2 {
				t.Fatalf("loaded = %d images, starts %d", len(res.Images), rpc.count())
			}
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("not loaded: %+v, %v", res, err)
		}
		time.Sleep(time.Millisecond)
	}
}

// localRow는 docker image ls --format "{{json .}}"의 한 줄이다.
func localRow(repo, tag, id, digest, size string) string {
	b, _ := json.Marshal(map[string]string{"Repository": repo, "Tag": tag, "ID": id, "Digest": digest, "Size": size,
		"CreatedAt": "2026-11-02 18:14:00 +0900 KST", "Containers": "1"})
	return string(b) + "\n"
}

func TestParseLocalImages(t *testing.T) {
	a, b := id64("a"), id64("b")
	images := "docker image ls --all --digests\n\nWARNING: fake warning\n" +
		localRow("example/web", "1.0", id64("1"), a, "1.5GB") +
		localRow("example/web", "1.0", id64("1"), b, "1.5GB") +
		localRow("<none>", "<none>", id64("2"), "<none>", "10MB") +
		localRow("<none>", "<none>", id64("3"), "<none>", "20MB") +
		localRow("example/media", "<none>", id64("4"), b, "12.5kB")
	users := "docker container ls\n" + id64("1") + " web\n" + id64("1") + " media\n" + id64("1") + " web\n" + id64("3") + " \n"
	got, err := ParseLocalImages(images, users)
	if err != nil || len(got) != 3 {
		t.Fatalf("images = %+v, %v", got, err)
	}
	none, media, web := got[0], got[1], got[2]
	want := api.ComposeImage{
		Repository: "example/web", Tag: "1.0", Ref: "example/web:1.0", PullRef: "example/web:1.0", IDs: []string{id64("1")},
		Digests: []string{a, b}, InUse: true, Projects: []string{"media", "web"}, Update: "na",
		// OMV의 convertToBytes처럼 1024 단위로 환산한다.
		Size: 3 << 29, Created: "2026-11-02T09:14:00Z",
	}
	if !reflect.DeepEqual(web, want) {
		t.Errorf("web = %+v", web)
	}
	if !reflect.DeepEqual(none.IDs, []string{id64("2"), id64("3")}) || !none.InUse || len(none.Projects) != 0 || none.Size != 20<<20 || len(none.Digests) != 0 {
		t.Errorf("none = %+v", none)
	}
	if media.Ref != "" || media.PullRef != "example/media@"+b || media.InUse || media.Size != 12800 {
		t.Errorf("media = %+v", media)
	}
	if got, err := ParseLocalImages("", ""); err != nil || len(got) != 0 {
		t.Errorf("empty = %+v, %v", got, err)
	}
	// 다른 형식(Podman의 JSON 배열, 소문자 칸만 있는 행)은 빈 목록이 아니라 오류다.
	for _, bad := range []string{"[\n {\n  \"Id\": \"x\"\n }\n]", `{"Id": "x", "Names": ["example/web:1.0"]}`, "{broken",
		`{"Id": "` + strings.Repeat("a", 64) + `", "repository": "example/web", "tag": "1.0"}`} {
		if _, err := ParseLocalImages(bad, ""); !errors.Is(err, errLocalImages) {
			t.Errorf("ParseLocalImages(%q) err = %v", bad, err)
		}
	}
}

// localList는 로컬 목록을 둔 imageList다. 확인 결과의 모든 경우가 들어 있다.
func localList(clock *testClock) (*imageList, []api.ComposeImage) {
	l := newImageList(time.Millisecond)
	l.Now = clock.Now
	images, _ := ParseImages([]byte(imagesList))
	for i := range images {
		images[i].Update = "na"
	}
	l.setLocal(images, l.gen)
	return l, images
}

func updates(res api.ComposeImagesResponse) map[string]string {
	out := map[string]string{}
	for _, im := range res.Images {
		out[im.Repository+":"+im.Tag] = im.Update
	}
	return out
}

// started는 받기가 모두 n번 시작했는지다. 로컬 목록의 요청은 받기를 기다리지 않으므로 잠깐 기다려 센다.
func started(rpc *stubImages, n int) bool {
	for deadline := time.Now().Add(5 * time.Second); rpc.count() < n && time.Now().Before(deadline); {
		time.Sleep(time.Millisecond)
	}
	return rpc.count() == n
}

// 로컬 목록이 있으면 목록 요청은 기다리지 않고 답하고, 업데이트 여부는 받기가 끝난 뒤 채운다.
func TestImageListLocalChecks(t *testing.T) {
	const web, tool = "example/web:1.0", "registry.example.com:5000/team/tool:1.2"
	rpc := &stubImages{release: make(chan struct{}), body: imagesList}
	clock := newTestClock()
	l, images := localList(clock)
	l.Wait = time.Hour
	ctx := context.Background()

	res, err := l.Fetch(ctx, rpc, false)
	if err != nil || !res.Loaded || !res.Local || !res.Loading || len(res.Images) != 4 || !started(rpc, 1) {
		t.Fatalf("first = %+v, %v", res, err)
	}
	// 태그나 digest가 없는 이미지는 확인할 것이 없다.
	if u := updates(res); u[web] != "checking" || u["<none>:<none>"] != "na" || u["example/media:<none>"] != "na" {
		t.Errorf("checking = %v", u)
	}
	rpc.release <- struct{}{}
	waitIdle(t, l)
	res, _ = l.Fetch(ctx, rpc, false)
	if u := updates(res); res.Loading || !started(rpc, 1) || u[web] != "available" {
		t.Errorf("checked = %+v, starts %d", u, rpc.count())
	}

	// 조작 뒤에도 이미지가 그대로면 다시 확인하지 않는다. 새로 받아 digest가 바뀐 이미지가 있으면 확인한다.
	l.Invalidate()
	l.setLocal(images, l.gen)
	if res, _ = l.Fetch(ctx, rpc, false); res.Loading || !started(rpc, 1) || updates(res)[web] != "available" {
		t.Errorf("unchanged after invalidate = %v, starts %d", updates(res), rpc.count())
	}
	pulled := slices.Clone(images)
	i := slices.IndexFunc(pulled, func(im api.ComposeImage) bool { return im.Ref == web })
	pulled[i].Digests = []string{id64("9")}
	l.setLocal(pulled, l.gen)
	if res, _ = l.Fetch(ctx, rpc, false); !res.Loading || !started(rpc, 2) || updates(res)[web] != "checking" {
		t.Errorf("pulled = %v, starts %d", updates(res), rpc.count())
	}
	// OMV가 예전 digest로 답해도(OMV의 캐시) 쉬지 않고 다시 확인하지 않는다.
	rpc.release <- struct{}{}
	waitIdle(t, l)
	if res, _ = l.Fetch(ctx, rpc, false); res.Loading || !started(rpc, 2) || updates(res)[web] != "na" {
		t.Errorf("mismatch = %v, starts %d", updates(res), rpc.count())
	}
	// TTL이 지나거나 새로 고치면 다시 확인한다. 그동안 이미 확인한 결과는 남는다.
	clock.Add(l.TTL)
	if res, _ = l.Fetch(ctx, rpc, false); !res.Loading || !started(rpc, 3) || updates(res)[tool] != "timeout" {
		t.Errorf("expired = %v, starts %d", updates(res), rpc.count())
	}
	rpc.release <- struct{}{}
	waitIdle(t, l)
	if res, _ = l.Fetch(ctx, rpc, true); !res.Loading || !started(rpc, 4) {
		t.Errorf("refresh = %+v, starts %d", res, rpc.count())
	}
	rpc.release <- struct{}{}
	waitIdle(t, l)
}

// 확인이 실패해도 로컬 목록은 보이고, 결과가 없는 이미지는 확인 실패다. RetryAfter가 지나면 다시 확인한다.
func TestImageListLocalCheckFailure(t *testing.T) {
	rpc := &stubImages{release: make(chan struct{}), fail: errors.New("omv down")}
	close(rpc.release)
	clock := newTestClock()
	l, _ := localList(clock)
	ctx := context.Background()
	l.Fetch(ctx, rpc, false)
	waitIdle(t, l)
	res, err := l.Fetch(ctx, rpc, false)
	if err != nil || res.Loading || len(res.Images) != 4 || !started(rpc, 1) || updates(res)["example/web:1.0"] != "failed" {
		t.Fatalf("failed = %+v, %v, starts %d", res, err, rpc.count())
	}
	clock.Add(l.RetryAfter)
	if l.Fetch(ctx, rpc, false); !started(rpc, 2) {
		t.Errorf("starts = %d after RetryAfter", rpc.count())
	}
	waitIdle(t, l)
}

// 받는 동안 조작이 있었던 로컬 목록은 이미 있는 목록을 바꾸지 않는다. 로컬 목록을 받을 수 없게 되면 OMV 목록을 다시 받는다.
func TestImageListLocalStaleAndDrop(t *testing.T) {
	rpc := &stubImages{release: make(chan struct{}), body: `{"total": 0, "data": []}`, stopped: true}
	close(rpc.release)
	l, images := localList(newTestClock())
	l.Wait = 5 * time.Second
	gen := l.gen
	l.forget([]string{"example/web:1.0"}, nil)
	l.Invalidate()
	l.setLocal(images, gen)
	if _, ok := l.find("example/web:1.0"); ok {
		t.Error("stale local list brought a removed image back")
	}
	l.dropLocal(errLocalImages)
	res, err := l.Fetch(context.Background(), rpc, false)
	if err != nil || res.Local || !res.RuntimeStopped || len(res.Images) != 0 || rpc.count() != 1 {
		t.Errorf("after drop = %+v, %v, starts %d", res, err, rpc.count())
	}
}

// 조작은 대상의 형식을 검사하고 목록에 없는 대상을 OMV에 보내지 않는다.
func TestImageTargetRejects(t *testing.T) {
	l := newImageList(time.Millisecond)
	images, _ := ParseImages([]byte(imagesList))
	l.images, l.ok, l.at = images, true, time.Now()
	for _, target := range []string{
		"", "example/web", "example/web@sha256:" + strings.Repeat("a", 64), "example/web:1.0;id", "example/web:1.0 x", "$(id)",
		"example/web:1.0,example/web:2.0", "example/web:1.0<br/>x", "-f", "example/web:9.9", strings.Repeat("9", 64),
	} {
		if _, err := imageTarget(l, target); !errors.Is(err, addons.ErrInvalidTarget) {
			t.Errorf("imageTarget(%q) err = %v", target, err)
		}
	}
	if got, err := imageTarget(l, "sha256:"+strings.Repeat("3", 64)); err != nil || got != id64("3") {
		t.Errorf("id target = %q, %v", got, err)
	}
}
