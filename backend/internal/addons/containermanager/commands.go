package containermanager

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"maru/backend/internal/addons"
	"maru/backend/internal/api"
	"maru/backend/internal/jobs"
)

// command는 compose 명령 하나다. Name은 조작 이름이자 작업의 명령(Job.command)이며, 프론트의 명령 표
// (src/addons/container-manager/jobs.ts의 COMPOSE_COMMANDS)와 같아야 한다.
type command struct {
	Name string
	// Args는 Compose.doCommand의 command로 보내는 docker compose 인자다(고정값). OMV가 공백으로 나눠 낱말마다
	// 이스케이프한다(compose 8.2의 getComposeRunProcess). 옛 플러그인이 이스케이프하지 않더라도 고정값이라 안전하다.
	Args string
	// Confirm은 실행 전에 확인을 받는 명령이다(돌던 컨테이너를 멈추거나 지운다).
	Confirm bool
}

// commands는 compose 명령 표다. 워크벤치 Files 탭의 명령과 같고, 다시 시작(restart)은 maru가 더했다.
var commands = []command{
	{Name: "up", Args: "up -d"},
	{Name: "up-orphans", Args: "up -d --remove-orphans"},
	{Name: "down", Args: "down", Confirm: true},
	{Name: "down-orphans", Args: "down --remove-orphans", Confirm: true},
	{Name: "pull", Args: "pull"},
	{Name: "restart", Args: "restart", Confirm: true},
	{Name: "stop", Args: "stop", Confirm: true},
	{Name: "build", Args: "build"},
	{Name: "build-pull", Args: "build --pull"},
	{Name: "build-nocache", Args: "build --no-cache"},
}

// 조작마다 기다리는 시간. compose 명령은 작업을 시작하기만 하고 작업은 서버가 따로 끝까지 지켜본다.
const (
	commandTimeout = time.Minute
	// saveTimeout: 새 파일은 OMV가 설정을 적용(salt)하고, 저장할 때마다 docker compose config로 검사한다.
	saveTimeout = 5 * time.Minute
	// deleteTimeout: Compose.deleteFile은 docker compose down이 끝날 때까지 돌아오지 않고, 그 뒤 compose 모듈을 적용한다.
	deleteTimeout = 15 * time.Minute
	importTimeout = time.Minute
	queryTimeout  = 2 * time.Minute
)

// 입력 상한(바이트). JSON 이스케이프로 늘어나는 만큼을 더해 조작의 입력 상한을 정한다.
const (
	// maxFileBytes는 compose 파일·환경 변수 파일·override 하나의 상한이다.
	maxFileBytes = 256 << 10
	// maxDescription은 설명의 상한이다. 설명은 OMV가 compose 파일 첫머리 주석 한 줄에 쓴다.
	maxDescription = 512
	fileInputLimit = 2 * (3*maxFileBytes + maxDescription + 1024)
	envInputLimit  = 2 * (maxFileBytes + 1024)
	// commandInputLimit은 uuid 목록(jobs.MaxSteps개)의 상한이다.
	commandInputLimit = jobs.MaxSteps*40 + 64
)

// manifestActions는 manifest의 조작 선언이다. 모두 관리자 전용이다.
func manifestActions() []api.ActionDecl {
	out := make([]api.ActionDecl, 0, len(commands)+len(containerCommands)+13)
	for _, c := range commands {
		out = append(out, api.ActionDecl{Name: c.Name, Admin: true, Confirm: c.Confirm})
	}
	out = append(out,
		api.ActionDecl{Name: "create", Admin: true},
		api.ActionDecl{Name: "save", Admin: true},
		api.ActionDecl{Name: "delete", Admin: true, Confirm: true},
		api.ActionDecl{Name: "import", Admin: true, Confirm: true},
		api.ActionDecl{Name: "global-env-save", Admin: true},
		api.ActionDecl{Name: "check", Admin: true},
		api.ActionDecl{Name: "ps", Admin: true},
		api.ActionDecl{Name: "logs", Admin: true},
		api.ActionDecl{Name: "refresh", Admin: true},
		api.ActionDecl{Name: "container-logs", Admin: true},
		api.ActionDecl{Name: "container-inspect", Admin: true},
		api.ActionDecl{Name: "container-prune", Admin: true, Confirm: true},
		api.ActionDecl{Name: "container-stats-live", Admin: true},
	)
	for _, c := range containerCommands {
		out = append(out, api.ActionDecl{Name: c.Name, Admin: true, Confirm: c.Confirm})
	}
	return append(out, sectionDecls()...)
}

// actions는 조작의 구현이다. 목록을 바꾸는 조작은 끝나면(실패해도) 목록 캐시를 비운다.
func actions(cache *addons.SharedCache[api.ComposeProjectsResponse], views containerViews, more sectionSet, poll time.Duration) map[string]addons.Action {
	m := make(map[string]addons.Action, len(commands)+len(containerCommands)+13)
	for _, c := range commands {
		m[c.Name] = addons.Action{Timeout: commandTimeout, Input: commandInputLimit, Query: startCommand(c, cache)}
	}
	m["create"] = addons.Action{Timeout: saveTimeout, Input: fileInputLimit, Query: createFile(cache)}
	m["save"] = addons.Action{Timeout: saveTimeout, Input: fileInputLimit, Run: saveFile(cache)}
	m["delete"] = addons.Action{Timeout: deleteTimeout, Run: deleteFile(cache)}
	m["import"] = addons.Action{Timeout: importTimeout, Run: importFile(cache)}
	m["global-env-save"] = addons.Action{Timeout: saveTimeout, Input: envInputLimit, Run: saveGlobalEnv}
	m["check"] = addons.Action{Timeout: queryTimeout, Query: checkFile(poll)}
	m["ps"] = addons.Action{Timeout: queryTimeout, Query: listContainers(poll)}
	m["logs"] = addons.Action{Timeout: queryTimeout, Query: readLogs(poll)}
	m["refresh"] = addons.Action{Timeout: commandTimeout, Run: refreshCache(views, cache)}
	m["container-logs"] = addons.Action{Timeout: queryTimeout, Query: readContainerLogs(poll)}
	m["container-inspect"] = addons.Action{Timeout: queryTimeout, Query: inspectContainer(poll)}
	m["container-prune"] = addons.Action{Timeout: pruneTimeout, Query: pruneContainers(views, cache, poll)}
	m["container-stats-live"] = addons.Action{Timeout: liveTimeout, Query: readLiveStats(views, poll), Polled: true}
	for _, c := range containerCommands {
		m[c.Name] = addons.Action{Timeout: containerTimeout, Run: runContainer(c, views, cache, poll)}
	}
	// 이미지·네트워크·볼륨 구역의 조작(sections.go).
	for name, a := range more.actions {
		m[name] = a
	}
	return m
}

// errJobBusy는 서버 백그라운드 작업이 진행 중이라 거절한다는 뜻이다(compose 명령 시작 전 확인, 지우기).
var errJobBusy = &addons.ActionError{Status: http.StatusConflict, Code: api.ErrJobBusy, Message: "a job is already running"}

// startCommand는 고른 프로젝트마다 단계 하나인 compose 작업을 시작하는 조작이다. 결과는 작업 id다.
//
// Compose.doCommand는 파라미터를 검사하지 않으므로 uuid는 형식을 검사하고 Compose.getFile로 있는지 확인하며, 단계 이름도
// 그 응답의 이름으로 정한다(브라우저 값을 쓰지 않는다). command2는 비워 보낸다(빠지면 PHP 경고).
func startCommand(c command, cache *addons.SharedCache[api.ComposeProjectsResponse]) func(context.Context, addons.ActionRequest) (any, error) {
	return func(ctx context.Context, req addons.ActionRequest) (any, error) {
		if req.Target != "" {
			return nil, addons.ErrInvalidTarget
		}
		var in api.ComposeCommandInput
		if err := decodeInput(req.Input, &in); err != nil || len(in.UUIDs) == 0 || len(in.UUIDs) > jobs.MaxSteps {
			return nil, addons.ErrInvalidTarget
		}
		seen := make(map[string]bool, len(in.UUIDs))
		for _, u := range in.UUIDs {
			if !validUUID(u) || seen[u] {
				return nil, addons.ErrInvalidTarget
			}
			seen[u] = true
		}
		if req.Jobs == nil {
			return nil, errors.New("container-manager: no job starter")
		}
		// 프로젝트를 하나씩 확인하기 전에 거절할 수 있으면 먼저 거절한다(시작할 때 다시 확인한다).
		if req.Jobs.Busy() {
			return nil, errJobBusy
		}
		steps := make([]addons.JobStep, 0, len(in.UUIDs))
		for i, u := range in.UUIDs {
			f, err := getFile(ctx, req.RPC, u)
			if err != nil {
				return nil, err
			}
			label := stepLabel(f.Name)
			header := "==> " + label + ": docker compose " + c.Args + "\n"
			if i > 0 {
				header = "\n" + header
			}
			steps = append(steps, addons.JobStep{
				Label:  label,
				Params: map[string]string{"uuid": u, "command": c.Args, "command2": ""},
				Header: header,
			})
		}
		defer cache.Invalidate()
		id, err := req.Jobs.Start(ctx, addons.JobRequest{Kind: string(jobs.KindCompose), Command: c.Name, Steps: steps})
		if err != nil {
			return nil, err
		}
		return api.ComposeJobStarted{JobID: id}, nil
	}
}

// stepLabel은 프로젝트 이름을 작업 단계 이름으로 쓸 수 있게 다듬는다. 제어 문자는 '?'로 바꾸고 jobs.MaxStepLabel
// 바이트를 넘으면 글자 경계에서 자른다(워크벤치로 만든 이름은 형식 제한이 없다).
func stepLabel(name string) string {
	s := strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return '?'
		}
		return r
	}, strings.ToValidUTF8(name, "?"))
	if s == "" {
		s = "?"
	}
	for len(s) > jobs.MaxStepLabel {
		_, size := utf8.DecodeLastRuneInString(s)
		s = s[:len(s)-size]
	}
	return s
}

// decodeInput은 조작의 입력(JSON 객체)을 out에 엄격하게 읽는다. 없거나 모르는 필드, 뒤에 붙은 값이 있으면 오류다.
func decodeInput(raw json.RawMessage, out any) error {
	if len(raw) == 0 {
		return errors.New("missing input")
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(out); err != nil {
		return err
	}
	if dec.More() {
		return errors.New("trailing data after input")
	}
	return nil
}

// composeFile은 Compose.getFile 응답(conf.service.compose.file)이다.
type composeFile struct {
	UUID         string `json:"uuid"`
	Name         string `json:"name"`
	Description  string `json:"description"`
	Body         string `json:"body"`
	ShowEnv      bool   `json:"showenv"`
	Env          string `json:"env"`
	ShowOverride bool   `json:"showoverride"`
	Override     string `json:"override"`
}

// getFile은 uuid의 compose 파일이다. OMV가 없는 객체라고 거절하면 잘못된 대상이다.
func getFile(ctx context.Context, rpc addons.RPCCaller, uuid string) (composeFile, error) {
	var f composeFile
	if !validUUID(uuid) {
		return f, addons.ErrInvalidTarget
	}
	if err := addons.CallInto(ctx, rpc, "Compose", "getFile", map[string]string{"uuid": uuid}, &f); err != nil {
		if omvRefused(err) {
			return f, fmt.Errorf("%w: %w", addons.ErrInvalidTarget, err)
		}
		return f, err
	}
	if f.Name == "" {
		return f, fmt.Errorf("%w: compose file without a name", addons.ErrInvalidTarget)
	}
	return f, nil
}
