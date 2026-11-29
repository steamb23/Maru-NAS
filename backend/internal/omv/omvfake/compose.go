package omvfake

import (
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// compose 플러그인의 Files 탭(engined/rpc/compose.inc, openmediavault-compose 8.2). 모두 관리자 전용이다.
//
//   - Compose.get: 설정(conf.service.compose)의 일부. sharedfolderref만 의미가 있다(ComposeNoFolder면 빈 문자열)
//   - Compose.getFileList (rpc.common.getlist): {total, data}. 행마다 uuid·name·description·showenv·showoverride와
//     status("UP,STOPPED,DOWN"), filedate(유닉스 초), build, 컨테이너마다 "<br/>"로 이은 image·svcname·uptime, 포트마다
//     이은 ports(TCP는 <a href="http://fake-nas.local:포트">로 감싼다). 공유 폴더가 없으면 "Please set shared folder for
//     file storage."로 실패한다
//   - Compose.getFile·deleteFile (rpc.common.objectuuid): 없는 uuid면 설정 객체를 찾지 못한 오류다. deleteFile은 실제처럼
//     compose 모듈을 적용 대기로 남긴다(설정 객체 삭제 알림, 플러그인이 적용하지 않는다)
//   - Compose.setFile (rpc.compose.setfile): 일곱 필드가 모두 있어야 한다. 새 객체(OMV_CONFIGOBJECT_NEW_UUID)는 이름이
//     같으면 거절한다. docker compose config 검사를 흉내 내 탭으로 들여 쓴 줄이 있으면 그 줄 번호와 함께 거절한다
//   - Compose.importChanges: 파일 내용 대신 DiskBody(있으면)로 본문을 바꾼다
//   - Compose.getGlobalEnv·setGlobalEnv: {enabled, globalenv}. setGlobalEnv도 compose 모듈을 적용 대기로 남긴다. 새 파일의
//     setFile은 플러그인이 바로 적용하므로 남기지 않는다
//   - Compose.doCommand {uuid, command, command2}·doCommandList {uuids(쉼표), command, command2}: 명령을 백그라운드 작업으로
//     흉내 내고 상태 파일 이름을 돌려준다. 명령이 실패하면(ComposeFail에 있는 프로젝트, config 검사 실패) 출력 끝에
//     "*** ERROR #1 ***"를 붙인다. doCommand의 config만은 실제처럼 붙이지 않는다. up·down·stop·restart는 작업이 끝나면
//     프로젝트 상태를 바꾼다

// ComposeFile은 compose 플러그인 Files 탭의 파일 하나다.
type ComposeFile struct {
	UUID         string
	Name         string
	Description  string
	Body         string
	Env          string
	Override     string
	ShowEnv      bool
	ShowOverride bool
	// State는 프로젝트 컨테이너의 상태다: running, exited, 빈 값(컨테이너 없음, down).
	State string
	// Status는 컨테이너 STATUS 문구다(State가 있을 때, Up 3 days 등).
	Status string
	// Services는 프로젝트의 서비스다. 비어 있으면 본문의 services:에서 읽는다.
	Services []ComposeService
	// FileDate는 파일 수정 시각(유닉스 초)이다.
	FileDate int64
	// DiskBody가 있으면 importChanges가 본문을 이 값으로 바꾼다(파일을 직접 고친 것을 흉내 낸다).
	DiskBody string
}

// ComposeService는 프로젝트의 서비스(컨테이너 하나)다.
type ComposeService struct {
	Name  string
	Image string
	// Ports는 "게시->대상/프로토콜 [주소]" 형식의 포트다(compose.inc의 getPort가 만드는 글자).
	Ports []ComposePort
	// Optional이면 openmediavault.compose.optional 라벨이 붙은 컨테이너다(목록에서 빠진다).
	Optional bool
}

// ComposePort는 docker compose ps의 Publishers 항목이다.
type ComposePort struct {
	URL       string
	Target    int
	Published int
	Protocol  string
}

// ComposeConfig는 가짜 compose 플러그인의 Files 탭 상태다. SetComposeConfig로 바꾼다.
type ComposeConfig struct {
	Files []ComposeFile
	// GlobalEnv·GlobalEnvEnabled는 global.env다.
	GlobalEnv        string
	GlobalEnvEnabled bool
	// NoFolder면 compose 설정에 파일을 둘 공유 폴더가 없다.
	NoFolder bool
	// Fail은 명령이 실패하는 프로젝트 이름이다.
	Fail []string
	// overrides는 컨테이너 이름 → 컨테이너 하나만 바꾼 상태다(containers.go). 프로젝트 명령이 끝나면 지운다.
	overrides map[string]containerOverride
}

// ComposeNoFolderMessage는 공유 폴더가 없을 때의 문구다(OMV 소스와 같다, gettext 원문).
const ComposeNoFolderMessage = "Please set shared folder for file storage."

// composeNewUUID는 OMV_CONFIGOBJECT_NEW_UUID다.
const composeNewUUID = "fa4b1c66-ef79-11e5-87a0-0002b3a176b4"

// DefaultComposeConfig는 개발 서버와 테스트가 쓰는 합성 프로젝트다.
func DefaultComposeConfig() ComposeConfig {
	web := func(name, image string, port int) ComposeService {
		return ComposeService{Name: name, Image: image, Ports: []ComposePort{
			{URL: "0.0.0.0", Target: port, Published: port, Protocol: "tcp"},
			{URL: "::", Target: port, Published: port, Protocol: "tcp"},
		}}
	}
	return ComposeConfig{
		GlobalEnvEnabled: true,
		GlobalEnv:        "# shared by every project\nTZ=Etc/UTC\nPUID=1000\nPGID=100\n",
		Fail:             []string{"flaky"},
		Files: []ComposeFile{
			{
				UUID: "c0ffee00-0000-4000-8000-000000000001", Name: "media", Description: "Media server",
				Body:  "services:\n  media:\n    image: example/media:10.10\n    container_name: media\n    ports:\n      - 8096:8096\n    volumes:\n      - CHANGE_TO_COMPOSE_DATA_PATH/media/config:/config\n    restart: unless-stopped\n",
				State: "running", Status: "Up 3 days", FileDate: 1764300000,
				Services: []ComposeService{web("media", "example/media:10.10", 8096)},
			},
			{
				UUID: "c0ffee00-0000-4000-8000-000000000002", Name: "cloud", Description: "File sync with database",
				Body: "services:\n  app:\n    image: example/cloud:30\n    ports:\n      - 8080:80\n    environment:\n      - DB_PASSWORD=${DB_PASSWORD}\n    depends_on:\n      - db\n  db:\n    image: example/mariadb:11\n    environment:\n      - MARIADB_PASSWORD=${DB_PASSWORD}\n  dbadmin:\n    image: example/dbadmin:5\n    labels:\n      - openmediavault.compose.optional=true\n",
				Env:  "DB_PASSWORD=fake-password-not-real\n", ShowEnv: true,
				Override: "services:\n  app:\n    restart: always\n", ShowOverride: true,
				State: "running", Status: "Up 2 hours", FileDate: 1764200000,
				Services: []ComposeService{
					{Name: "app", Image: "example/cloud:30", Ports: []ComposePort{{URL: "0.0.0.0", Target: 80, Published: 8080, Protocol: "tcp"}}},
					{Name: "db", Image: "example/mariadb:11", Ports: []ComposePort{{Target: 3306, Protocol: "tcp"}}},
					{Name: "dbadmin", Image: "example/dbadmin:5", Optional: true},
				},
			},
			{
				UUID: "c0ffee00-0000-4000-8000-000000000003", Name: "dns", Description: "Local DNS",
				Body:  "services:\n  dns:\n    image: example/dns:2\n    ports:\n      - 53:53/udp\n      - 127.0.0.1:5380:80\n",
				State: "exited", Status: "Exited (0) 5 hours ago", FileDate: 1764100000,
				Services: []ComposeService{{Name: "dns", Image: "example/dns:2", Ports: []ComposePort{
					{URL: "0.0.0.0", Target: 53, Published: 53, Protocol: "udp"},
					{URL: "127.0.0.1", Target: 80, Published: 5380, Protocol: "tcp"},
				}}},
			},
			{
				UUID: "c0ffee00-0000-4000-8000-000000000004", Name: "builder", Description: "Built from a local Dockerfile",
				Body:     "services:\n  builder:\n    build: ./src\n    image: local/builder:dev\n",
				FileDate: 1764000000,
			},
			{
				UUID: "c0ffee00-0000-4000-8000-000000000005", Name: "flaky", Description: "Fails every command",
				Body:     "services:\n  flaky:\n    image: example/flaky:latest\n",
				FileDate: 1763900000,
			},
		},
	}
}

// SetComposeConfig는 가짜 compose 플러그인의 Files 탭 상태를 바꾼다.
func (s *Server) SetComposeConfig(c ComposeConfig) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.compose = c
}

// ComposeConfig는 가짜 compose 플러그인의 Files 탭 상태다(테스트가 저장 결과를 확인할 때 쓴다).
func (s *Server) ComposeConfig() ComposeConfig {
	s.mu.Lock()
	defer s.mu.Unlock()
	c := s.compose
	c.Files = slices.Clone(c.Files)
	return c
}

// handleCompose는 compose 플러그인의 Files 탭 RPC를 처리한다. 모르는 메서드면 ok가 false다. s.mu를 쥔 채로 부른다.
func (s *Server) handleCompose(sess *session, method string, params json.RawMessage) (any, *rpcError, bool) {
	switch method {
	case "get", "getFileList", "getFile", "setFile", "deleteFile", "importChanges", "getGlobalEnv", "setGlobalEnv", "doCommand", "doCommandList":
	default:
		return nil, nil, false
	}
	if !sess.admin {
		return nil, errStatus(http.StatusForbidden, "Invalid context role."), true
	}
	c := &s.compose
	noFolder := errStatus(http.StatusInternalServerError, ComposeNoFolderMessage)
	switch method {
	case "get":
		ref := "fa4e0000-0000-4000-8000-0000000000c0"
		if c.NoFolder {
			ref = ""
		}
		return map[string]any{"sharedfolderref": ref, "datasharedfolderref": "", "runconfig": true, "showcmd": false, "podman": false}, nil, true
	case "getFileList":
		var p struct {
			Start *int `json:"start"`
		}
		if json.Unmarshal(params, &p) != nil || p.Start == nil {
			return nil, errStatus(http.StatusInternalServerError, "Invalid RPC parameters."), true
		}
		if c.NoFolder {
			return nil, noFolder, true
		}
		data := []map[string]any{}
		for _, f := range c.Files {
			data = append(data, c.composeRow(f))
		}
		return map[string]any{"total": len(data), "data": data}, nil, true
	case "getFile":
		i, e := c.find(params)
		if e != nil {
			return nil, e, true
		}
		return composeAssoc(c.Files[i]), nil, true
	case "setFile":
		res, e := c.setFile(params, s.Now().Unix())
		return res, e, true
	case "deleteFile":
		i, e := c.find(params)
		if e != nil {
			return nil, e, true
		}
		c.Files = slices.Delete(slices.Clone(c.Files), i, i+1)
		s.markDirty("compose")
		return nil, nil, true
	case "importChanges":
		if c.NoFolder {
			return nil, noFolder, true
		}
		i, e := c.find(params)
		if e != nil {
			return nil, e, true
		}
		c.Files = slices.Clone(c.Files)
		if c.Files[i].DiskBody != "" {
			c.Files[i].Body, c.Files[i].DiskBody = c.Files[i].DiskBody, ""
		}
		return composeAssoc(c.Files[i]), nil, true
	case "getGlobalEnv":
		return map[string]any{"enabled": c.GlobalEnvEnabled, "globalenv": c.GlobalEnv}, nil, true
	case "setGlobalEnv":
		var p struct {
			Enabled   *bool   `json:"enabled"`
			GlobalEnv *string `json:"globalenv"`
		}
		if json.Unmarshal(params, &p) != nil || p.Enabled == nil || p.GlobalEnv == nil {
			return nil, errStatus(http.StatusInternalServerError, "Invalid RPC parameters."), true
		}
		if c.NoFolder {
			return nil, noFolder, true
		}
		c.GlobalEnvEnabled, c.GlobalEnv = *p.Enabled, *p.GlobalEnv
		s.markDirty("compose")
		return nil, nil, true
	case "doCommand", "doCommandList":
		res, e := s.composeCommand(method, params)
		return res, e, true
	}
	return nil, nil, false
}

// find는 파라미터의 uuid로 파일을 찾는다.
func (c *ComposeConfig) find(params json.RawMessage) (int, *rpcError) {
	var p struct {
		UUID *string `json:"uuid"`
	}
	if json.Unmarshal(params, &p) != nil || p.UUID == nil {
		return 0, errStatus(http.StatusInternalServerError, "Invalid RPC parameters.")
	}
	return c.index(*p.UUID)
}

func (c *ComposeConfig) index(uuid string) (int, *rpcError) {
	i := slices.IndexFunc(c.Files, func(f ComposeFile) bool { return f.UUID == uuid })
	if i < 0 {
		return 0, errStatus(http.StatusInternalServerError,
			fmt.Sprintf("Failed to get configuration object (xpath=//services/compose/files/file[uuid='%s']).", uuid))
	}
	return i, nil
}

// setFile은 Compose.setFile을 처리한다.
func (c *ComposeConfig) setFile(params json.RawMessage, now int64) (any, *rpcError) {
	var p struct {
		UUID         *string `json:"uuid"`
		Name         *string `json:"name"`
		Description  *string `json:"description"`
		Body         *string `json:"body"`
		ShowEnv      *bool   `json:"showenv"`
		Env          *string `json:"env"`
		ShowOverride *bool   `json:"showoverride"`
		Override     *string `json:"override"`
	}
	if json.Unmarshal(params, &p) != nil || p.UUID == nil || p.Name == nil || *p.Name == "" || p.Description == nil ||
		p.Body == nil || p.ShowEnv == nil || p.Env == nil || p.ShowOverride == nil || p.Override == nil {
		return nil, errStatus(http.StatusInternalServerError, "Invalid RPC parameters.")
	}
	if c.NoFolder {
		return nil, errStatus(http.StatusInternalServerError, ComposeNoFolderMessage)
	}
	if msg := composeCheck(*p.Body, *p.Override); msg != "" {
		return nil, errStatus(http.StatusInternalServerError, msg)
	}
	f := ComposeFile{
		UUID: *p.UUID, Name: *p.Name, Description: *p.Description, Body: *p.Body, Env: *p.Env, Override: *p.Override,
		ShowEnv: *p.ShowEnv, ShowOverride: *p.ShowOverride, FileDate: now,
	}
	c.Files = slices.Clone(c.Files)
	if f.UUID == composeNewUUID {
		if slices.ContainsFunc(c.Files, func(o ComposeFile) bool { return o.Name == f.Name }) {
			return nil, errStatus(http.StatusInternalServerError, "The configuration object is not unique. An object with the property 'name' and value '"+f.Name+"' already exists.")
		}
		f.UUID = fakeUUID()
		c.Files = append(c.Files, f)
		return composeAssoc(f), nil
	}
	i, e := c.index(f.UUID)
	if e != nil {
		return nil, e
	}
	old := c.Files[i]
	f.State, f.Status, f.DiskBody = old.State, old.Status, old.DiskBody
	// 서비스가 본문에서 나오는 프로젝트는 본문을 따라가고, 정해 둔 서비스는 그대로 둔다.
	f.Services = old.Services
	c.Files[i] = f
	return composeAssoc(f), nil
}

// tabIndent는 탭으로 들여 쓴 줄이다(YAML은 탭 들여쓰기를 받지 않는다).
var tabIndent = regexp.MustCompile(`^ *\t`)

// composeCheck는 OMV의 checkFileSyntax(docker compose config)를 흉내 낸다. 실패하면 docker compose의 문구다.
func composeCheck(body, override string) string {
	for _, f := range []struct{ name, text string }{{"test.yml", body}, {"test.override.yml", override}} {
		for i, line := range strings.Split(f.text, "\n") {
			if tabIndent.MatchString(line) {
				return fmt.Sprintf("yaml: line %d: found character that cannot start any token\nfailed to load /tmp/compose_check_0a1b2c3d/%s", i+1, f.name)
			}
		}
	}
	if !strings.Contains(body, "services:") {
		return "validating /tmp/compose_check_0a1b2c3d/test.yml: services must be a mapping"
	}
	return ""
}

func fakeUUID() string {
	h := newID()
	return h[0:8] + "-" + h[8:12] + "-4" + h[13:16] + "-8" + h[17:20] + "-" + h[20:32]
}

func composeAssoc(f ComposeFile) map[string]any {
	return map[string]any{
		"uuid": f.UUID, "name": f.Name, "description": f.Description, "body": f.Body,
		"showenv": f.ShowEnv, "env": f.Env, "showoverride": f.ShowOverride, "override": f.Override,
	}
}

// servicesOf는 프로젝트의 서비스다. 정해 두지 않았으면 본문의 services: 아래 두 칸 들여 쓴 이름과 그 image:를 읽는다.
func servicesOf(f ComposeFile) []ComposeService {
	if len(f.Services) > 0 {
		return f.Services
	}
	var out []ComposeService
	in := false
	for _, line := range strings.Split(f.Body, "\n") {
		switch {
		case line == "services:":
			in = true
		case in && strings.HasPrefix(line, "  ") && !strings.HasPrefix(line, "   ") && strings.HasSuffix(strings.TrimSpace(line), ":"):
			out = append(out, ComposeService{Name: strings.TrimSuffix(strings.TrimSpace(line), ":"), Image: "local/" + f.Name + ":latest"})
		case in && len(out) > 0 && strings.HasPrefix(strings.TrimSpace(line), "image:"):
			out[len(out)-1].Image = strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(line), "image:"))
		case in && line != "" && !strings.HasPrefix(line, " "):
			in = false
		}
	}
	return out
}

// composeRow는 getFileList의 한 행이다. 컨테이너 하나만 바꾼 상태(overrides)를 반영한다.
func (c *ComposeConfig) composeRow(f ComposeFile) map[string]any {
	var images, names, uptimes, ports []string
	running, exited, down := 0, 0, 0
	services := servicesOf(f)
	if f.State == "" {
		down++
	}
	for _, sv := range services {
		if f.State == "" || sv.Optional {
			continue
		}
		status := f.Status
		if ov, ok := c.overrides[composeContainerName(f, sv)]; ok {
			if ov.Removed {
				continue
			}
			status = ov.Status
		}
		if st := stateOf(status); st == "running" || st == "paused" || st == "restarting" {
			running++
		} else {
			exited++
		}
		images, names, uptimes = append(images, sv.Image), append(names, sv.Name), append(uptimes, status)
		for _, p := range sv.Ports {
			port := ""
			if p.Target > 0 && p.Published > 0 {
				port = strconv.Itoa(p.Published) + "->"
			}
			port += strconv.Itoa(p.Target) + "/" + p.Protocol
			if p.URL != "" {
				port += " [" + p.URL + "]"
			}
			if p.Protocol == "tcp" {
				href := p.Published
				if href == 0 {
					href = p.Target
				}
				port = fmt.Sprintf(`<a href="http://fake-nas.local:%d" target="_blank">%s</a>`, href, port)
			}
			ports = append(ports, port)
		}
	}
	var status []string
	if running > 0 {
		status = append(status, "UP")
	}
	if exited > 0 {
		status = append(status, "STOPPED")
	}
	if down > 0 {
		status = append(status, "DOWN")
	}
	return map[string]any{
		"uuid": f.UUID, "name": f.Name, "description": f.Description, "showenv": f.ShowEnv, "showoverride": f.ShowOverride,
		"status": strings.Join(status, ","), "filedate": f.FileDate, "build": strings.Contains(strings.ToLower(f.Body), "build:"),
		"image": strings.Join(images, "<br/>"), "ports": strings.Join(ports, "<br/>"),
		"svcname": strings.Join(names, "<br/>"), "uptime": strings.Join(uptimes, "<br/>"),
	}
}

// composeCommand는 doCommand·doCommandList의 백그라운드 작업을 등록한다. s.mu를 쥔 채로 부른다.
func (s *Server) composeCommand(method string, params json.RawMessage) (any, *rpcError) {
	var p struct {
		UUID     string `json:"uuid"`
		UUIDs    string `json:"uuids"`
		Command  string `json:"command"`
		Command2 string `json:"command2"`
	}
	if json.Unmarshal(params, &p) != nil {
		return nil, errStatus(http.StatusInternalServerError, "Invalid RPC parameters.")
	}
	uuids := []string{p.UUID}
	if method == "doCommandList" {
		uuids = nil
		for _, u := range strings.Split(p.UUIDs, ",") {
			if u = strings.TrimSpace(u); u != "" {
				uuids = append(uuids, u)
			}
		}
	}
	c := &s.compose
	var idx []int
	for _, u := range uuids {
		i, e := c.index(u)
		if e != nil {
			return nil, e
		}
		idx = append(idx, i)
	}
	verb := strings.Fields(p.Command)
	if len(verb) == 0 {
		return nil, errStatus(http.StatusInternalServerError, "Invalid RPC parameters.")
	}
	var chunks []string
	var after []func()
	for _, i := range idx {
		f := c.Files[i]
		out, state, ok := composeRun(f, verb[0], p.Command2, slices.Contains(c.Fail, f.Name))
		chunks = append(chunks, out...)
		// 실패 표시는 0이 아닌 종료 코드에 붙는다. doCommand의 config만 붙이지 않는다(compose.inc).
		if !ok && (method == "doCommandList" || verb[0] != "config") {
			chunks = append(chunks, "\n\n*** ERROR #1 ***\n\n")
		}
		if ok && state != nil {
			uuid := f.UUID
			after = append(after, func() {
				if j, e := s.compose.index(uuid); e == nil {
					s.compose.Files = slices.Clone(s.compose.Files)
					s.compose.clearOverrides(s.compose.Files[j])
					s.compose.Files[j].State, s.compose.Files[j].Status = state[0], state[1]
				}
			})
		}
	}
	return s.startJob(&bgJob{chunks: chunks, polls: s.bgPolls, onDone: func() {
		for _, fn := range after {
			fn()
		}
	}}), nil
}

// composeRun은 프로젝트 하나에 명령을 흉내 낸 출력 조각, 끝난 뒤의 상태(State, Status, 바꾸지 않으면 nil), 성공 여부다.
func composeRun(f ComposeFile, verb, args string, fail bool) ([]string, []string, bool) {
	services := servicesOf(f)
	if fail && verb != "config" && verb != "ps" && verb != "logs" {
		return []string{" Container " + f.Name + "-1  Error\n", "Error response from daemon: fake failure for " + f.Name + "\n"}, nil, false
	}
	var out []string
	each := func(format string) {
		for _, sv := range services {
			out = append(out, fmt.Sprintf(format, f.Name+"-"+sv.Name+"-1", sv.Name, sv.Image))
		}
	}
	switch verb {
	case "up":
		each(" Container %[1]s  Creating\n")
		each(" Container %[1]s  Started\n")
		return out, []string{"running", "Up Less than a second"}, true
	case "down":
		if f.State == "" {
			return nil, nil, true
		}
		each(" Container %[1]s  Stopping\n")
		each(" Container %[1]s  Removed\n")
		out = append(out, " Network "+f.Name+"_default  Removed\n")
		return out, []string{"", ""}, true
	case "stop":
		if f.State == "" {
			return nil, nil, true
		}
		each(" Container %[1]s  Stopped\n")
		return out, []string{"exited", "Exited (0) Less than a second ago"}, true
	case "restart":
		if f.State == "" {
			return nil, nil, true
		}
		each(" Container %[1]s  Restarting\n")
		each(" Container %[1]s  Started\n")
		return out, []string{"running", "Up Less than a second"}, true
	case "pull":
		each(" %[2]s Pulling\n")
		each(" %[2]s Downloading [=====>                                ]  12.5MB/96.1MB\n")
		each(" %[2]s Downloading [=========================>            ]  64.0MB/96.1MB\n")
		each(" %[2]s Pulled\n")
		return out, nil, true
	case "build":
		if !strings.Contains(strings.ToLower(f.Body), "build:") {
			return []string{"No services to build\n"}, nil, true
		}
		each(" Service %[2]s  Building\n")
		each(" Service %[2]s  Built\n")
		return out, nil, true
	case "config":
		if msg := composeCheck(f.Body, f.Override); msg != "" {
			return []string{msg + "\n"}, nil, false
		}
		if strings.Contains(args, "--quiet") {
			return nil, nil, true
		}
		return []string{"name: " + f.Name + "\n" + f.Body}, nil, true
	case "ps":
		out = append(out, "NAME                IMAGE                    SERVICE    STATUS\n")
		if f.State != "" {
			each("%-19[1]s %-24[3]s %-10[2]s " + f.Status + "\n")
		}
		return out, nil, true
	case "logs":
		if f.State == "" {
			return nil, nil, true
		}
		each("%[2]s-1  | 2026-11-29T09:00:00.000000000Z Starting %[2]s\n")
		each("%[2]s-1  | 2026-11-29T09:00:01.000000000Z Using DB_PASSWORD=fake-password-not-real\n")
		each("%[2]s-1  | 2026-11-29T09:00:02.000000000Z Ready\n")
		return out, nil, true
	}
	return []string{"unknown command: " + verb + "\n"}, nil, false
}
