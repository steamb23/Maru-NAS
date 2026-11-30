package omvfake

import (
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"testing"
)

// bgRun은 백그라운드 작업을 끝까지 읽어 출력과 실패 문구, 폴링 수를 돌려준다.
func bgRun(t *testing.T, s *Server, sid string, r rpcReply) (string, string, int) {
	t.Helper()
	var filename string
	if r.status != http.StatusOK || json.Unmarshal(r.result, &filename) != nil {
		t.Fatalf("start: %d %s %s", r.status, r.result, r.err)
	}
	var out strings.Builder
	pos := 0
	for polls := 1; polls < 1000; polls++ {
		g := call(t, s, sid, "Exec", "getOutput", map[string]any{"filename": filename, "pos": pos})
		if g.err != "" {
			return out.String(), g.err, polls
		}
		var res struct {
			Pos     int    `json:"pos"`
			Output  string `json:"output"`
			Running bool   `json:"running"`
		}
		json.Unmarshal(g.result, &res)
		out.WriteString(res.Output)
		pos = res.Pos
		if !res.Running {
			return out.String(), "", polls
		}
	}
	t.Fatal("bg job did not end")
	return "", "", 0
}

type imageRowT struct {
	ID, IDs, Ref, PullRef, Repo, Tag, Digest, Status, Projects string
	InUse                                                      bool
	Size                                                       int64
}

func imageRows(t *testing.T, s *Server, sid string) map[string]imageRowT {
	t.Helper()
	r := call(t, s, sid, "Compose", "getImages", map[string]any{"start": 0, "limit": nil})
	var res struct {
		Data []struct {
			ID       string `json:"id"`
			IDs      string `json:"ids"`
			Ref      string `json:"ref"`
			PullRef  string `json:"pullref"`
			Repo     string `json:"repo"`
			Tag      string `json:"tag"`
			Digest   string `json:"digest"`
			Status   string `json:"status"`
			Projects string `json:"projects"`
			InUse    bool   `json:"inuse"`
			Size     int64  `json:"size"`
		} `json:"data"`
	}
	if r.status != http.StatusOK || json.Unmarshal(r.result, &res) != nil {
		t.Fatalf("getImages: %d %s", r.status, r.err)
	}
	out := map[string]imageRowT{}
	for _, d := range res.Data {
		out[d.Repo+":"+d.Tag] = imageRowT{d.ID, d.IDs, d.Ref, d.PullRef, d.Repo, d.Tag, d.Digest, d.Status, d.Projects, d.InUse, d.Size}
	}
	return out
}

func TestImagesList(t *testing.T) {
	s := New(DefaultUsers(), 0)
	sid := login(t, s, "admin")
	rows := imageRows(t, s, sid)

	// 프로젝트 컨테이너가 쓰는 이미지는 프로젝트 이름이, 프로젝트 밖의 컨테이너만 쓰는 이미지는 빈 프로젝트가 붙는다.
	if r := rows["example/cloud:30"]; !r.InUse || r.Projects != "cloud" || r.Ref != "example/cloud:30" || r.PullRef != r.Ref {
		t.Errorf("cloud:30 = %+v", r)
	}
	if r := rows["example/web:1.0"]; !r.InUse || r.Projects != "" || r.ID != imageID("example/web:1.0") {
		t.Errorf("web = %+v", r)
	}
	if r := rows["example/cloud:29"]; r.InUse || r.Status != "CURRENT" {
		t.Errorf("cloud:29 = %+v", r)
	}
	// 태그 없는 이미지는 한 행으로 합치고 ref는 id를 쉼표로 잇는다.
	d := rows["<none>:<none>"]
	if strings.Count(d.ID, "<br/>") != 2 || strings.Count(d.IDs, ",") != 2 || d.Ref != d.IDs || d.PullRef != "" || d.Status != "NA" {
		t.Errorf("dangling = %+v", d)
	}
	if r := rows["example/media:<none>"]; !strings.HasPrefix(r.PullRef, "example/media@sha256:") {
		t.Errorf("untagged media = %+v", r)
	}

	// 관리자가 아니면 거절한다.
	if r := call(t, s, login(t, s, "user"), "Compose", "getImages", map[string]any{"start": 0}); r.status != http.StatusForbidden {
		t.Errorf("user getImages = %d", r.status)
	}
}

// Docker가 돌지 않으면 getImages는 실제 OMV처럼 오류 없이 빈 목록을 준다.
func TestImagesDockerStopped(t *testing.T) {
	s := New(DefaultUsers(), 0)
	d := DefaultPluginData()
	for i := range d.Services {
		if d.Services[i].Name == "Docker" {
			d.Services[i].Running = false
		}
	}
	s.SetPluginData(d)
	sid := login(t, s, "admin")
	if rows := imageRows(t, s, sid); len(rows) != 0 {
		t.Errorf("rows = %v", rows)
	}
	out, fail, _ := bgRun(t, s, sid, call(t, s, sid, "Compose", "getImagesBg", map[string]any{"start": 0, "limit": nil}))
	if fail != "" || strings.TrimSpace(out) != `{"data":[],"total":0}` {
		t.Errorf("getImagesBg = %q, %q", out, fail)
	}
}

func TestImagesBgCold(t *testing.T) {
	s := New(DefaultUsers(), 0)
	s.SetImagesColdPolls(5)
	sid := login(t, s, "admin")
	list := func() int {
		out, fail, polls := bgRun(t, s, sid, call(t, s, sid, "Compose", "getImagesBg", map[string]any{"start": 0, "limit": nil}))
		if fail != "" || !strings.Contains(out, `"total"`) {
			t.Fatalf("getImagesBg: %q %q", out, fail)
		}
		return polls
	}
	cold := list()
	warm := list()
	call(t, s, sid, "Compose", "clearCacheFiles", nil)
	again := list()
	if cold != warm+5 || again != cold {
		t.Errorf("polls cold=%d warm=%d after clear=%d", cold, warm, again)
	}
}

func TestImageCommands(t *testing.T) {
	s := New(DefaultUsers(), 0)
	sid := login(t, s, "admin")
	cmd := func(command, id string) rpcReply {
		return call(t, s, sid, "Compose", "doDockerImageCmd", map[string]string{"command": command, "id": id})
	}
	if r := cmd("tag", "example/web:1.0"); !strings.Contains(r.err, "Invalid image command") {
		t.Errorf("tag = %+v", r)
	}
	if r := cmd("rm", " ,<br/>"); r.err != "No image specified." {
		t.Errorf("empty = %+v", r)
	}

	// 컨테이너가 쓰는 이미지는 지우지 못한다.
	if out, fail, _ := bgRun(t, s, sid, cmd("rm", "example/web:1.0")); !strings.Contains(out, "conflict") || !strings.HasPrefix(fail, "Failed to execute command") {
		t.Errorf("rm in use: %q %q", out, fail)
	}
	if out, fail, _ := bgRun(t, s, sid, cmd("rm", "example/cloud:29")); fail != "" || !strings.Contains(out, "Untagged: example/cloud:29") {
		t.Errorf("rm: %q %q", out, fail)
	}
	if _, ok := imageRows(t, s, sid)["example/cloud:29"]; ok {
		t.Error("cloud:29 not removed")
	}

	out, fail, _ := bgRun(t, s, sid, cmd("inspect", "example/web:1.0"))
	var docs []struct {
		ID       string   `json:"Id"`
		RepoTags []string `json:"RepoTags"`
	}
	if fail != "" || json.Unmarshal([]byte(out), &docs) != nil || len(docs) != 1 || !slices.Equal(docs[0].RepoTags, []string{"example/web:1.0"}) {
		t.Errorf("inspect: %q %q", out, fail)
	}
	if _, fail, _ := bgRun(t, s, sid, cmd("inspect", "example/none:1")); !strings.Contains(fail, "No such image") {
		t.Errorf("inspect missing: %q", fail)
	}

	// 업데이트가 있던 태그를 받으면 예전 이미지는 태그 없는 이미지가 되고, 그 이미지를 쓰던 컨테이너는 계속 쓴다.
	old := imageRows(t, s, sid)["example/media:10.10"]
	out, fail, _ = bgRun(t, s, sid, cmd("pull", "example/media:10.10,example/missing:1.0"))
	if fail != "Failed to pull: example/missing:1.0" || !strings.Contains(out, "Downloaded newer image for example/media:10.10") {
		t.Errorf("pull: %q %q", out, fail)
	}
	rows := imageRows(t, s, sid)
	if r := rows["example/media:10.10"]; r.Status != "CURRENT" || r.ID == old.ID || r.InUse {
		t.Errorf("pulled media = %+v", r)
	}
	if d := rows["<none>:<none>"]; !strings.Contains(d.IDs, old.ID) || !d.InUse || d.Projects != "media" {
		t.Errorf("old media = %+v", d)
	}
}

func TestImagePrune(t *testing.T) {
	s := New(DefaultUsers(), 0)
	sid := login(t, s, "admin")
	prune := func(command string) string {
		out, fail, _ := bgRun(t, s, sid, call(t, s, sid, "Compose", "doPrune", map[string]string{"command": command}))
		if fail != "" {
			t.Fatalf("%s: %s", command, fail)
		}
		return out
	}
	out := prune("image prune")
	// 이미지 4개와 그 레이어 줄이 하나씩이다(실제 docker처럼 레이어도 "deleted:"로 적는다).
	if strings.Count(out, "deleted: ") != 8 || strings.Contains(out, "untagged: example/cloud") {
		t.Errorf("image prune = %q", out)
	}
	rows := imageRows(t, s, sid)
	if _, ok := rows["<none>:<none>"]; ok {
		t.Error("dangling images left")
	}
	if _, ok := rows["example/media:<none>"]; ok {
		t.Error("untagged image with a digest left")
	}
	if _, ok := rows["example/cloud:29"]; !ok {
		t.Error("image prune removed a tagged image")
	}
	out = prune("image prune --all")
	if !strings.Contains(out, "untagged: example/cloud:29") || strings.Contains(out, "example/web:1.0") {
		t.Errorf("image prune --all = %q", out)
	}
	rows = imageRows(t, s, sid)
	for key, r := range rows {
		if !r.InUse {
			t.Errorf("unused image left: %s", key)
		}
	}
	if _, ok := rows["example/web:1.0"]; !ok {
		t.Error("image in use removed")
	}
}
