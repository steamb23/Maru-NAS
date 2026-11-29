package omvfake

import (
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"testing"
)

// volumeRow는 Compose.getVolumes의 data 한 행이다.
type volumeRow struct {
	Name       string `json:"name"`
	Size       *int64 `json:"size"`
	Driver     string `json:"driver"`
	Containers string `json:"containers"`
}

type volumeRows []volumeRow

func getVolumes(t *testing.T, s *Server, sid string) volumeRows {
	t.Helper()
	r := call(t, s, sid, "Compose", "getVolumes", map[string]any{"start": 0, "limit": nil})
	var res struct {
		Total int        `json:"total"`
		Data  volumeRows `json:"data"`
	}
	if r.status != http.StatusOK || json.Unmarshal(r.result, &res) != nil || res.Total != len(res.Data) {
		t.Fatalf("getVolumes: %d %s %s", r.status, r.result, r.err)
	}
	return res.Data
}

func (rows volumeRows) find(name string) (int, bool) {
	i := slices.IndexFunc(rows, func(r volumeRow) bool { return r.Name == name })
	return i, i >= 0
}

// waitBg는 백그라운드 작업이 끝날 때까지 Exec.isRunning을 묻고 실패 문구를 돌려준다(성공이면 빈 문자열).
func waitBg(t *testing.T, s *Server, sid string, r rpcReply) string {
	t.Helper()
	var name string
	if r.status != http.StatusOK || json.Unmarshal(r.result, &name) != nil {
		t.Fatalf("start: %d %s %s", r.status, r.result, r.err)
	}
	for range 100 {
		res := call(t, s, sid, "Exec", "isRunning", map[string]string{"filename": name})
		if res.err != "" {
			return res.err
		}
		var st struct {
			Running bool `json:"running"`
		}
		json.Unmarshal(res.result, &st)
		if !st.Running {
			return ""
		}
	}
	t.Fatal("job did not finish")
	return ""
}

func TestVolumesList(t *testing.T) {
	s := New(DefaultUsers(), 0)
	sid := login(t, s, "admin")
	rows := getVolumes(t, s, sid)
	i, ok := rows.find("cloud_db")
	if !ok || rows[i].Containers != "cloud-db-1" || rows[i].Size == nil || rows[i].Driver != "local" {
		t.Errorf("cloud_db = %+v", rows[i])
	}
	if i, ok := rows.find("music-nfs"); !ok || rows[i].Size != nil || rows[i].Containers != "media-media-1" {
		t.Errorf("music-nfs = %+v", rows)
	}
	if i, ok := rows.find("builder_cache"); !ok || rows[i].Containers != "" {
		t.Errorf("builder_cache = %+v", rows)
	}
	if r := call(t, s, login(t, s, "user"), "Compose", "getVolumes", map[string]any{"start": 0}); r.status != http.StatusForbidden {
		t.Errorf("user: %d", r.status)
	}
}

func TestVolumesCreate(t *testing.T) {
	s := New(DefaultUsers(), 0)
	sid := login(t, s, "admin")
	params := map[string]any{
		"name": "media-nfs", "driver": "local", "advanced": true, "mounttype": "nfs", "device": ":/export/media",
		"mountoptions": "addr=192.0.2.10,rw", "driveropts": "", "labels": "",
	}
	r := call(t, s, sid, "Compose", "setVolume", params)
	if r.status != http.StatusOK || string(r.result) != `["media-nfs"]` {
		t.Fatalf("setVolume: %d %s %s", r.status, r.result, r.err)
	}
	if opts := s.VolumeOptions("media-nfs"); opts["type"] != "nfs" || opts["o"] != "addr=192.0.2.10,rw" || opts["device"] != ":/export/media" {
		t.Errorf("options = %v", opts)
	}
	// 같은 이름은 docker처럼 성공으로 끝나고 바꾸지 않는다.
	params["mountoptions"] = "addr=198.51.100.1"
	if r := call(t, s, sid, "Compose", "setVolume", params); r.status != http.StatusOK || s.VolumeOptions("media-nfs")["o"] != "addr=192.0.2.10,rw" {
		t.Errorf("same name: %d %v", r.status, s.VolumeOptions("media-nfs"))
	}
	// docker가 실패하면 명령줄이 든 ExecException 문구다.
	r = call(t, s, sid, "Compose", "setVolume", map[string]any{"name": "bad name", "driver": "local"})
	if r.status != http.StatusInternalServerError || !strings.HasPrefix(r.err, "Failed to execute command '") ||
		!strings.Contains(r.err, "with exit code '1': Error response from daemon: create bad name:") {
		t.Errorf("bad name: %d %s", r.status, r.err)
	}
	s.SetVolumeFaults(VolumeFaults{CreateNoop: true})
	if r := call(t, s, sid, "Compose", "setVolume", map[string]any{"name": "ghost"}); r.status != http.StatusOK || slices.Contains(s.VolumeNames(), "ghost") {
		t.Errorf("noop: %d %v", r.status, s.VolumeNames())
	}
}

func TestVolumesCommand(t *testing.T) {
	s := New(DefaultUsers(), 0)
	sid := login(t, s, "admin")
	rm := func(name string) string {
		return waitBg(t, s, sid, call(t, s, sid, "Compose", "doDockerVolumeCmd", map[string]string{"command": "rm", "name": name}))
	}
	if msg := rm("old-photos"); msg != "" || slices.Contains(s.VolumeNames(), "old-photos") {
		t.Errorf("rm old-photos: %q", msg)
	}
	// 정지된 컨테이너가 쓰는 볼륨도 지우지 않는다.
	if msg := rm("dns_config"); !strings.Contains(msg, "volume is in use") {
		t.Errorf("rm dns_config: %q", msg)
	}
	if msg := rm("missing"); !strings.Contains(msg, "no such volume") {
		t.Errorf("rm missing: %q", msg)
	}
	r := call(t, s, sid, "Compose", "doDockerVolumeCmd", map[string]string{"command": "inspect", "name": "backup-cifs"})
	var name string
	json.Unmarshal(r.result, &name)
	out := call(t, s, sid, "Exec", "getOutput", map[string]any{"filename": name, "pos": 0})
	var res struct {
		Output string `json:"output"`
	}
	json.Unmarshal(out.result, &res)
	var docs []map[string]any
	if err := json.Unmarshal([]byte(res.Output), &docs); err != nil || len(docs) != 1 || docs[0]["Name"] != "backup-cifs" {
		t.Errorf("inspect = %q", res.Output)
	}
}

func TestVolumesPrune(t *testing.T) {
	s := New(DefaultUsers(), 0)
	sid := login(t, s, "admin")
	before := len(s.VolumeNames())
	r := call(t, s, sid, "Compose", "doPrune", map[string]string{"command": "volume prune"})
	if msg := waitBg(t, s, sid, r); msg != "" {
		t.Fatal(msg)
	}
	// 쓰는 컨테이너가 없는 이름 없는 볼륨 둘만 지운다(web이 쓰는 이름 없는 볼륨, 이름 있는 볼륨은 남는다).
	names := s.VolumeNames()
	if len(names) != before-2 || !slices.Contains(names, anonymousVolume("web")) || !slices.Contains(names, "builder_cache") {
		t.Errorf("after prune = %v", names)
	}
}
