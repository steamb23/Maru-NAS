package containermanager

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
	"time"

	"maru/backend/internal/api"
	"maru/backend/internal/jobs"
)

// fileList는 Compose.getFileList 응답의 합성 값이다(compose.inc 8.2의 형식).
const fileList = `{"total": 3, "data": [
  {"uuid": "c0ffee00-0000-4000-8000-000000000002", "name": "web", "description": "Web stack", "showenv": true,
   "showoverride": false, "status": "UP", "filedate": 1764200000, "build": false,
   "image": "example/web:1<br/>example/db:16",
   "ports": "<a href=\"http://nas.example.com:8080\" target=\"_blank\">8080->80/tcp [0.0.0.0]</a><br/><a href=\"http://nas.example.com:8080\" target=\"_blank\">8080->80/tcp [::]</a><br/><a href=\"http://nas.example.com:5432\" target=\"_blank\">5432/tcp</a>",
   "svcname": "web<br/>db", "uptime": "Up 2 hours<br/>Up 2 hours"},
  {"uuid": "c0ffee00-0000-4000-8000-000000000001", "name": "Alpha", "description": "", "showenv": false,
   "showoverride": false, "status": "STOPPED,DOWN", "filedate": "1764100000", "build": true,
   "image": "local/alpha:dev", "ports": "53->53/udp [0.0.0.0]<br/>garbage", "svcname": "alpha", "uptime": "Exited (0) 1 hour ago"},
  {"uuid": "c0ffee00-0000-4000-8000-000000000003", "name": "beta", "description": "", "showenv": false,
   "showoverride": false, "status": "", "filedate": 0, "build": false,
   "image": "", "ports": "", "svcname": "", "uptime": ""}
]}`

func TestParseFileList(t *testing.T) {
	res, err := ParseFileList(json.RawMessage(fileList))
	if err != nil {
		t.Fatal(err)
	}
	if !res.Configured || len(res.Projects) != 3 || res.LinkHost != "nas.example.com" {
		t.Fatalf("res = %+v", res)
	}
	names := []string{res.Projects[0].Name, res.Projects[1].Name, res.Projects[2].Name}
	if !reflect.DeepEqual(names, []string{"Alpha", "beta", "web"}) {
		t.Errorf("order = %v", names)
	}
	alpha, beta, web := res.Projects[0], res.Projects[1], res.Projects[2]
	if !reflect.DeepEqual(alpha.States, []string{"stopped", "down"}) || !alpha.Build || alpha.FileDate != "2025-11-25T19:46:40Z" {
		t.Errorf("alpha = %+v", alpha)
	}
	if !reflect.DeepEqual(alpha.Ports, []api.ComposePort{{Published: 53, Target: 53, Protocol: "udp", Addresses: []string{"0.0.0.0"}}}) {
		t.Errorf("alpha ports = %+v", alpha.Ports)
	}
	// 모든 컨테이너가 선택 컨테이너면 상태가 비어 있다. 파일이 없으면 시각도 없다.
	if len(beta.States) != 0 || len(beta.Containers) != 0 || len(beta.Ports) != 0 || beta.FileDate != "" {
		t.Errorf("beta = %+v", beta)
	}
	wantContainers := []api.ComposeContainer{
		{Service: "web", Image: "example/web:1", Status: "Up 2 hours"},
		{Service: "db", Image: "example/db:16", Status: "Up 2 hours"},
	}
	if !reflect.DeepEqual(web.Containers, wantContainers) {
		t.Errorf("web containers = %+v", web.Containers)
	}
	// 같은 포트를 IPv4·IPv6에 연 두 줄은 하나로 묶고, 링크(HTML)는 남기지 않는다.
	wantPorts := []api.ComposePort{
		{Published: 8080, Target: 80, Protocol: "tcp", Addresses: []string{"0.0.0.0", "::"}},
		{Published: 0, Target: 5432, Protocol: "tcp", Addresses: []string{}},
	}
	if !reflect.DeepEqual(web.Ports, wantPorts) {
		t.Errorf("web ports = %+v", web.Ports)
	}
}

func TestParseFileListRejectsGarbage(t *testing.T) {
	if _, err := ParseFileList(json.RawMessage(`[1, 2]`)); err == nil {
		t.Error("want error")
	}
}

func TestParseOutput(t *testing.T) {
	failed := ParseOutput("yaml: line 3: found character that cannot start any token\n\n\n*** ERROR #15 ***\n\n", false)
	if failed.OK || failed.ExitCode == nil || *failed.ExitCode != 15 || failed.Output != "yaml: line 3: found character that cannot start any token\n" {
		t.Errorf("failed = %+v", failed)
	}
	// 표시가 끝이 아닌 곳에 있으면(로그 내용) 실패가 아니다.
	ok := ParseOutput("app-1 | *** ERROR #1 *** in a log line\napp-1 | ready\n", false)
	if !ok.OK || ok.ExitCode != nil {
		t.Errorf("ok = %+v", ok)
	}
	// 잘린 출력은 반쪽 줄을 버리고 끝의 표시를 보지 않는다.
	cut := ParseOutput("line 1\nline 2\nhalf", true)
	if !cut.OK || !cut.Truncated || cut.Output != "line 1\nline 2\n" {
		t.Errorf("cut = %+v", cut)
	}
	if empty := ParseOutput("\n\n", false); empty.Output != "" || !empty.OK {
		t.Errorf("empty = %+v", empty)
	}
	// 제어 순서와 제어 문자는 지우고 캐리지 리턴은 줄 바꿈으로 바꾼다.
	if got := ParseOutput("\x1b[32mpulled\x1b[0m\r50%\rdone\x07\n", false).Output; got != "pulled\n50%\ndone\n" {
		t.Errorf("clean = %q", got)
	}
}

func TestStepLabel(t *testing.T) {
	if got := stepLabel("we\nird"); got != "we?ird" {
		t.Errorf("control = %q", got)
	}
	long := stepLabel(strings.Repeat("가", 100))
	if len(long) > jobs.MaxStepLabel || !strings.HasPrefix(long, "가") || strings.ContainsRune(long, '�') {
		t.Errorf("long = %d bytes", len(long))
	}
	if stepLabel("") != "?" {
		t.Error("empty label")
	}
}

func TestValidName(t *testing.T) {
	for _, ok := range []string{"web", "a", "my-app_2", "0day"} {
		if !ValidName(ok) {
			t.Errorf("%q should be valid", ok)
		}
	}
	for _, bad := range []string{"", "Web", "-web", "_web", "a/b", "..", "a.b", "a b", strings.Repeat("a", 65)} {
		if ValidName(bad) {
			t.Errorf("%q should be invalid", bad)
		}
	}
}

func TestCheckFileInput(t *testing.T) {
	good := api.ComposeFileInput{Description: "Web", Body: "services: {}\n"}
	if !checkFileInput(good) {
		t.Error("good input refused")
	}
	for name, in := range map[string]api.ComposeFileInput{
		"empty body":      {Body: " \n"},
		"newline in desc": {Description: "a\nservices:", Body: good.Body},
		"long desc":       {Description: strings.Repeat("a", maxDescription+1), Body: good.Body},
		"nul":             {Body: good.Body, Env: "A=\x00"},
		"huge override":   {Body: good.Body, Override: strings.Repeat("a", maxFileBytes+1)},
	} {
		if checkFileInput(in) {
			t.Errorf("%s accepted", name)
		}
	}
}

func TestDecodeInput(t *testing.T) {
	var in api.ComposeCommandInput
	if err := decodeInput(json.RawMessage(`{"uuids": ["a"]}`), &in); err != nil || len(in.UUIDs) != 1 {
		t.Errorf("decode = %v %+v", err, in)
	}
	for _, bad := range []string{``, `{"uuids": [], "extra": 1}`, `{"uuids": []} {}`, `[]`} {
		if decodeInput(json.RawMessage(bad), &in) == nil {
			t.Errorf("%q accepted", bad)
		}
	}
}

func TestValidUUID(t *testing.T) {
	if !validUUID("c0ffee00-0000-4000-8000-000000000001") || validUUID(newObjectUUID) || validUUID("C0FFEE00-0000-4000-8000-000000000001") ||
		validUUID("c0ffee00-0000-4000-8000-000000000001,c0ffee00-0000-4000-8000-000000000002") {
		t.Error("uuid check")
	}
}

// 조작마다 입력 상한이 정해져 있고, 명령은 프론트의 명령 표와 같은 이름이다(프론트는 tsc로 jobs.ts의 키를 검사한다).
func TestActionsMatchManifest(t *testing.T) {
	acts := actions(nil, newContainerViews(), newSections(sectionEnv{Poll: time.Millisecond, InvalidateAll: func() {}}), time.Millisecond)
	if len(acts) != len(Manifest.Actions) {
		t.Fatalf("actions = %d, manifest = %d", len(acts), len(Manifest.Actions))
	}
	for _, d := range Manifest.Actions {
		a, ok := acts[d.Name]
		if !ok || !d.Admin {
			t.Errorf("action %q: implemented %v admin %v", d.Name, ok, d.Admin)
		}
		_ = a
	}
	for _, name := range []string{"save", "create", "global-env-save", "up"} {
		if acts[name].Input == 0 {
			t.Errorf("%s takes no input", name)
		}
	}
	for _, name := range []string{"delete", "import", "check", "logs", "ps", "refresh", "container-logs", "container-inspect", "container-prune", "container-stop"} {
		if acts[name].Input != 0 {
			t.Errorf("%s takes input", name)
		}
	}
}

func TestLinkHost(t *testing.T) {
	for in, want := range map[string]string{
		`<a href="http://nas.example.com:8080" target="_blank">8080->80/tcp</a>`: "nas.example.com",
		`<a href="http://[fd00::1]:80" target="_blank">80/tcp</a>`:               "[fd00::1]",
		`<a href="http://bad host:80">80/tcp</a>`:                                "",
		`<a href="http://-bad:80">80/tcp</a>`:                                    "",
		`53->53/udp [0.0.0.0]`:                                                   "",
	} {
		if got := linkHost(in); got != want {
			t.Errorf("linkHost(%q) = %q, want %q", in, got, want)
		}
	}
}
