package containermanager

import (
	"encoding/json"
	"reflect"
	"slices"
	"strings"
	"testing"

	"maru/backend/internal/api"
)

// containerList는 Compose.getContainerList 응답의 합성 값이다(compose.inc 8.2: docker container ls --format json을
// OMV가 바꾼 행). execurl은 cterm 플러그인의 링크 모양이다(가짜 hmac).
const containerList = `{"total": 4, "data": [
  {"id": "aaaa", "name": "web-app-1", "image": "example/web:1",
   "execurl": "<a href=\"https://nas.example.com:5000/web-app-1/docker?user=admin&hmac=fakehmac0001&ts=1.5\" target=\"_blank\">link</a>",
   "ports": "<a href=\"http://nas.example.com:8080\" target=\"_blank\">0.0.0.0:8080->80/tcp</a><br/><a href=\"http://nas.example.com:8080\" target=\"_blank\">:8080->80/tcp</a><br/>5432/tcp",
   "mounts": "/srv/a:/data", "created": "2026-11-26 09:00:00 +0000 UTC", "state": "running", "status": "Up 2 hours (healthy)",
   "running": "2 hours ago", "command": "\"/init\"", "network": "web_default"},
  {"id": "bbbb", "name": "/standalone", "image": "example/tool:2", "execurl": "disabled",
   "ports": "<a href=\"http://nas.example.com:7000\" target=\"_blank\">[::]:7000-7002->7000-7002/tcp</a><br/>127.0.0.1:9000->9000/udp",
   "state": "exited", "status": "Exited (1) 3 hours ago", "network": "bridge,backend"},
  {"id": "cccc", "name": ["podman-one"], "image": "example/pod:3", "ports": "", "state": "Paused", "status": "Up 5 minutes (Paused)", "network": ["podnet"]},
  {"id": "dddd", "name": "", "image": "example/ghost:1", "ports": "", "state": "running", "status": "Up 1 second"}
]}`

// servicesList는 Compose.getServicesList 응답의 합성 값이다(프로젝트마다 docker compose ps).
const servicesList = `{"total": 1, "data": [
  {"name": "web-app-1", "image": "example/web:1", "project": "web", "service": "app",
   "execurl": "<a href=\"https://nas.example.com:5000/web-app-1/docker?user=admin&hmac=fakehmac0002&ts=1.5\">link</a>",
   "ports": "", "state": "running", "status": "Up 2 hours"}
]}`

func TestParseContainerList(t *testing.T) {
	res, err := ParseContainerList(json.RawMessage(containerList), json.RawMessage(servicesList))
	if err != nil {
		t.Fatal(err)
	}
	if res.LinkHost != "nas.example.com" || len(res.Containers) != 3 {
		t.Fatalf("res = %+v", res)
	}
	names := []string{res.Containers[0].Name, res.Containers[1].Name, res.Containers[2].Name}
	if !reflect.DeepEqual(names, []string{"podman-one", "standalone", "web-app-1"}) {
		t.Errorf("order = %v", names)
	}
	pod, tool, web := res.Containers[0], res.Containers[1], res.Containers[2]
	want := api.ComposeContainerInfo{
		ID: "aaaa", Name: "web-app-1", Image: "example/web:1", State: "running", Health: "healthy",
		Status: "Up 2 hours (healthy)", Project: "web", Service: "app", Networks: []string{"web_default"},
		Ports: []api.ComposePort{
			{Published: 8080, Target: 80, Protocol: "tcp", Addresses: []string{"0.0.0.0", "::"}},
			{Target: 5432, Protocol: "tcp", Addresses: []string{}},
		},
	}
	if !reflect.DeepEqual(web, want) {
		t.Errorf("web = %+v", web)
	}
	if tool.Project != "" || tool.State != "exited" || !reflect.DeepEqual(tool.Networks, []string{"bridge", "backend"}) {
		t.Errorf("tool = %+v", tool)
	}
	wantPorts := []api.ComposePort{
		{Published: 7000, Target: 7000, Protocol: "tcp", Addresses: []string{"::"}, Count: 3},
		{Published: 9000, Target: 9000, Protocol: "udp", Addresses: []string{"127.0.0.1"}},
	}
	if !reflect.DeepEqual(tool.Ports, wantPorts) {
		t.Errorf("tool ports = %+v", tool.Ports)
	}
	// podman은 이름·네트워크를 배열로, 상태를 대문자로 줄 수 있다. 모르는 State는 STATUS 문구로 정한다.
	if pod.State != "paused" || !reflect.DeepEqual(pod.Networks, []string{"podnet"}) || len(pod.Ports) != 0 {
		t.Errorf("pod = %+v", pod)
	}
	// 터미널 링크(hmac)는 응답에 남지 않는다.
	b, _ := json.Marshal(res)
	if strings.Contains(string(b), "hmac") || strings.Contains(string(b), "execurl") {
		t.Errorf("response leaks the terminal link: %s", b)
	}
}

// 프로젝트·서비스를 읽지 못하면 그 칸만 빈다.
func TestParseContainerListWithoutServices(t *testing.T) {
	res, err := ParseContainerList(json.RawMessage(containerList), nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range res.Containers {
		if c.Project != "" || c.Service != "" {
			t.Errorf("%s has project %q", c.Name, c.Project)
		}
	}
	if _, err := ParseContainerList(json.RawMessage(`{"data": "x"}`), nil); err == nil {
		t.Error("bad list accepted")
	}
}

func TestParseContainerPorts(t *testing.T) {
	cases := map[string][]api.ComposePort{
		"":                      {},
		"garbage<br/>80":        {},
		"8080/tcp":              {{Target: 8080, Protocol: "tcp", Addresses: []string{}}},
		"[::1]:8443->443/tcp":   {{Published: 8443, Target: 443, Protocol: "tcp", Addresses: []string{"::1"}}},
		"192.0.2.10:53->53/udp": {{Published: 53, Target: 53, Protocol: "udp", Addresses: []string{"192.0.2.10"}}},
		"0.0.0.0:8000-8001->8000-8001/tcp<br/>:8000-8001->8000-8001/tcp": {
			{Published: 8000, Target: 8000, Protocol: "tcp", Addresses: []string{"0.0.0.0", "::"}, Count: 2},
		},
	}
	for in, want := range cases {
		if got := ParseContainerPorts(in); !reflect.DeepEqual(got, want) {
			t.Errorf("%q = %+v, want %+v", in, got, want)
		}
	}
}

func TestParseStats(t *testing.T) {
	raw := `{"total": 2, "data": [
	  {"id": "aaaa", "name": "web-app-1", "cpu": 12.5, "memuse": 671088640, "memlim": 8589934592, "mem": 7.81,
	   "netin": 1048576, "netout": 2048, "blockin": 4096.0, "blockout": 0, "pids": 12},
	  {"id": "bbbb", "name": "db", "cpu": 0, "memuse": 104857600, "memlim": 8589934592, "pids": 3}
	]}`
	res, err := ParseStats(json.RawMessage(raw))
	if err != nil {
		t.Fatal(err)
	}
	want := []api.ComposeContainerStats{
		{Name: "db", MemoryUsed: 104857600, MemoryLimit: 8589934592, PIDs: 3},
		{Name: "web-app-1", CPU: 12.5, MemoryUsed: 671088640, MemoryLimit: 8589934592, NetIn: 1048576, NetOut: 2048, BlockIn: 4096, PIDs: 12},
	}
	if !reflect.DeepEqual(res.Stats, want) {
		t.Errorf("stats = %+v", res.Stats)
	}
}

func TestParseLiveStats(t *testing.T) {
	// compose 설정의 "명령 보이기"를 켜면 명령줄이 앞에 붙는다(Podman이면 export도). 형식의 쉼표로 칸 수가 맞아도
	// 이름 칸이 {{.Name}}이라 버린다. 막 시작한 컨테이너는 docker가 "--"를 준다.
	out := "export DOCKER_HOST=unix:///run/podman/podman.sock; docker stats " + liveStatsArgs + "\n\n" +
		"aaaa,web-app-1,12.50%,640MiB / 8GiB,7.81%,1.05MB / 2.05kB,4.1kB / 0B,12\n" +
		"bbbb,/db,0.00%,100MiB / 8GiB,1.22%,0B / 0B,0B / 0B,3\n" +
		"cccc,starting,--,-- / --,--,-- / --,-- / --,--\n" +
		"dddd,bad name,1%,1MiB / 1MiB,1%,0B / 0B,0B / 0B,1\n"
	res := ParseLiveStats(out, false)
	want := []api.ComposeContainerStats{
		{Name: "db", MemoryUsed: 104857600, MemoryLimit: 8589934592, PIDs: 3},
		{Name: "starting"},
		{Name: "web-app-1", CPU: 12.5, MemoryUsed: 671088640, MemoryLimit: 8589934592, NetIn: 1101004, NetOut: 2099, BlockIn: 4198, PIDs: 12},
	}
	if !reflect.DeepEqual(res.Stats, want) {
		t.Errorf("stats = %+v", res.Stats)
	}
	if !slices.Equal(res.Sources, []string{Source}) {
		t.Errorf("sources = %v", res.Sources)
	}

	// 잘린 출력의 마지막 줄은 버린다.
	cut := ParseLiveStats("aaaa,web,1%,1MiB / 2MiB,1%,0B / 0B,0B / 0B,1\nbbbb,db,2%,1MiB / 2Mi", true)
	if len(cut.Stats) != 1 || cut.Stats[0].Name != "web" {
		t.Errorf("cut stats = %+v", cut.Stats)
	}
	if empty := ParseLiveStats("", false); empty.Stats == nil || len(empty.Stats) != 0 {
		t.Errorf("empty stats = %#v", empty.Stats)
	}
}

// omvBytes는 compose 플러그인 getStats의 단위 변환과 같아야 한다(켜고 끌 때 값이 같게).
func TestOMVBytes(t *testing.T) {
	for in, want := range map[string]int64{
		"0B": 0, " 512KiB": 524288, "1.5GiB ": 1610612736, "2kB": 2048, "3MB": 3145728, "1TiB": 1 << 40, "--": 0, "": 0, "7B": 7,
	} {
		if got := omvBytes(in); got != want {
			t.Errorf("omvBytes(%q) = %d, want %d", in, got, want)
		}
	}
}

// inspectOutput은 docker inspect 출력의 합성 값이다(항목 하나의 배열).
const inspectOutput = `[
    {
        "Id": "aaaa",
        "Created": "2026-11-26T09:00:00.123456789Z",
        "Path": "/init",
        "Args": ["--config", "/config"],
        "State": {"Status": "running", "ExitCode": 0, "StartedAt": "2026-11-26T09:00:01.5Z", "FinishedAt": "0001-01-01T00:00:00Z",
                  "Health": {"Status": "healthy"}},
        "Image": "sha256:bbbb",
        "Name": "/web-app-1",
        "RestartCount": 2,
        "HostConfig": {"RestartPolicy": {"Name": "on-failure", "MaximumRetryCount": 5}},
        "Mounts": [
            {"Type": "volume", "Name": "web_cache", "Source": "/var/lib/docker/volumes/web_cache/_data", "Destination": "/cache", "RW": false},
            {"Type": "bind", "Source": "/srv/a", "Destination": "/config", "RW": true}
        ],
        "Config": {"Image": "example/web:1", "Env": ["TZ=Etc/UTC", "DB_PASSWORD=fake-password-not-real", "EMPTY="],
                   "Labels": {"com.docker.compose.project": "web", "a.label": "x"}},
        "NetworkSettings": {
            "Ports": {"80/tcp": [{"HostIp": "0.0.0.0", "HostPort": "8080"}, {"HostIp": "::", "HostPort": "8080"}], "5432/tcp": null, "443/tcp": []},
            "Networks": {"web_default": {"IPAddress": "172.18.0.2", "GlobalIPv6Address": ""}}
        }
    }
]
`

func TestParseInspect(t *testing.T) {
	d := ParseInspect(inspectOutput, false)
	if !d.Parsed || d.Name != "web-app-1" || d.Image != "example/web:1" || d.ImageID != "sha256:bbbb" || d.State != "running" ||
		d.Health != "healthy" || d.RestartCount != 2 || d.RestartPolicy != "on-failure:5" || d.Command != "/init --config /config" {
		t.Fatalf("detail = %+v", d)
	}
	if d.Created != "2026-11-26T09:00:00Z" || d.StartedAt != "2026-11-26T09:00:01Z" || d.FinishedAt != "" {
		t.Errorf("times = %q %q %q", d.Created, d.StartedAt, d.FinishedAt)
	}
	wantPorts := []api.ComposePort{
		{Published: 8080, Target: 80, Protocol: "tcp", Addresses: []string{"0.0.0.0", "::"}},
		{Target: 443, Protocol: "tcp", Addresses: []string{}},
		{Target: 5432, Protocol: "tcp", Addresses: []string{}},
	}
	if !reflect.DeepEqual(d.Ports, wantPorts) {
		t.Errorf("ports = %+v", d.Ports)
	}
	wantMounts := []api.ComposeMount{
		{Type: "volume", Name: "web_cache", Source: "/var/lib/docker/volumes/web_cache/_data", Destination: "/cache", ReadOnly: true},
		{Type: "bind", Source: "/srv/a", Destination: "/config"},
	}
	if !reflect.DeepEqual(d.Mounts, wantMounts) {
		t.Errorf("mounts = %+v", d.Mounts)
	}
	wantEnv := []api.ComposeKeyValue{{Name: "TZ", Value: "Etc/UTC"}, {Name: "DB_PASSWORD", Value: "fake-password-not-real"}, {Name: "EMPTY"}}
	if !reflect.DeepEqual(d.Env, wantEnv) {
		t.Errorf("env = %+v", d.Env)
	}
	if !reflect.DeepEqual(d.Labels, []api.ComposeKeyValue{{Name: "a.label", Value: "x"}, {Name: "com.docker.compose.project", Value: "web"}}) {
		t.Errorf("labels = %+v", d.Labels)
	}
	if !reflect.DeepEqual(d.Networks, []api.ComposeNetworkLink{{Name: "web_default", IPAddress: "172.18.0.2"}}) {
		t.Errorf("networks = %+v", d.Networks)
	}
	if !strings.HasPrefix(d.Raw, "[\n") {
		t.Errorf("raw = %q", d.Raw[:10])
	}
}

// compose 설정의 "명령 보이기"를 켜면 OMV가 출력 앞에 명령 줄을 붙인다. 원문은 그대로 두고 표는 읽는다.
func TestParseInspectShowCommand(t *testing.T) {
	d := ParseInspect("docker inspect web-app-1\n\n"+inspectOutput, false)
	if !d.Parsed || d.Name != "web-app-1" || !strings.HasPrefix(d.Raw, "docker inspect") {
		t.Errorf("detail = %+v", d)
	}
}

// 잘렸거나 읽을 수 없는 출력은 원문만 준다.
func TestParseInspectFallback(t *testing.T) {
	for _, tc := range []struct {
		text string
		cut  bool
	}{{inspectOutput, true}, {"Error: no such object", false}, {"[]", false}} {
		d := ParseInspect(tc.text, tc.cut)
		if d.Parsed || d.Raw == "" || d.Env == nil || d.Ports == nil {
			t.Errorf("%q: %+v", tc.text[:min(len(tc.text), 12)], d)
		}
	}
}

func TestValidContainerName(t *testing.T) {
	for _, ok := range []string{"web", "web-app-1", "a.b_c", "A1"} {
		if !ValidContainerName(ok) {
			t.Errorf("%q rejected", ok)
		}
	}
	for _, bad := range []string{"", "-f", ".hidden", "a b", "a;b", "a$(x)", "a/b", strings.Repeat("a", 129)} {
		if ValidContainerName(bad) {
			t.Errorf("%q accepted", bad)
		}
	}
}
