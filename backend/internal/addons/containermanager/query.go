package containermanager

import (
	"context"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"

	"maru/backend/internal/addons"
	"maru/backend/internal/api"
	"maru/backend/internal/jobs"
)

// 결과를 바로 읽는 조작(파일 검사, 컨테이너 목록, 로그). 명령은 OMV 백그라운드 작업으로 돌고 출력을 끝까지 읽어 돌려준다.
// 출력에는 환경 변수 값이 들어 있을 수 있으므로 서버는 기록·캐시하지 않는다.

const (
	// outputLimit은 검사·목록 출력의 상한이다.
	outputLimit = 256 << 10
	// logsLimit은 로그 출력의 상한이다. ReadBg는 앞부분을 남기므로 줄 수는 명령에서 정한다(logsTail).
	logsLimit = 2 << 20
	// logsTail은 서비스마다 읽을 마지막 로그 줄 수다.
	logsTail = 500
)

// checkFile은 저장된 compose 파일을 docker compose config로 검사한다. Compose.doCommand는 config가 실패해도 실패 표시를
// 붙이지 않으므로 uuid 하나로 Compose.doCommandList를 부른다. --quiet로 풀어낸 설정(환경 변수 값이 들어 있다)은 출력하지
// 않고 오류만 받는다. 검사는 OMV가 만든 파일(첫머리 주석이 붙어 있다)을 보므로 오류의 줄 번호가 편집기와 다를 수 있다.
func checkFile(poll time.Duration) queryFunc {
	return func(ctx context.Context, req addons.ActionRequest) (any, error) {
		if !validUUID(req.Target) {
			return nil, addons.ErrInvalidTarget
		}
		return runOutput(ctx, req.RPC, poll, "doCommandList", map[string]string{"uuids": req.Target, "command": "config", "command2": "--quiet"}, outputLimit)
	}
}

// listContainers는 프로젝트의 컨테이너 목록(docker compose ps --all)이다.
func listContainers(poll time.Duration) queryFunc {
	return func(ctx context.Context, req addons.ActionRequest) (any, error) {
		if !validUUID(req.Target) {
			return nil, addons.ErrInvalidTarget
		}
		return runOutput(ctx, req.RPC, poll, "doCommand", map[string]string{"uuid": req.Target, "command": "ps", "command2": "--all"}, outputLimit)
	}
}

// readLogs는 프로젝트의 최근 로그다(서비스마다 마지막 logsTail줄, 시각 포함).
func readLogs(poll time.Duration) queryFunc {
	args := "--no-color --timestamps --tail " + strconv.Itoa(logsTail)
	return func(ctx context.Context, req addons.ActionRequest) (any, error) {
		if !validUUID(req.Target) {
			return nil, addons.ErrInvalidTarget
		}
		return runOutput(ctx, req.RPC, poll, "doCommand", map[string]string{"uuid": req.Target, "command": "logs", "command2": args}, logsLimit)
	}
}

// queryFunc는 결과를 돌려주는 조작의 구현이다(addons.Action.Query).
type queryFunc = func(context.Context, addons.ActionRequest) (any, error)

// runOutput은 compose 명령을 OMV 백그라운드 작업으로 실행하고 출력을 끝까지 읽는다. 출력 끝의 실패 표시
// (jobs.ComposeFailMarker)로 성공 여부와 종료 코드를 가리고 표시는 지운다. OMV가 명령을 받지 않으면(없는 uuid)
// 잘못된 대상이다.
func runOutput(ctx context.Context, rpc addons.RPCCaller, poll time.Duration, method string, params map[string]string, limit int) (api.ComposeOutput, error) {
	var filename string
	if err := addons.CallInto(ctx, rpc, "Compose", method, params, &filename); err != nil {
		if omvRefused(err) {
			return api.ComposeOutput{}, fmt.Errorf("%w: %w", addons.ErrInvalidTarget, err)
		}
		return api.ComposeOutput{}, err
	}
	text, cut, err := addons.ReadBg(ctx, rpc, filename, poll, limit)
	if err != nil {
		if omvRefused(err) {
			return api.ComposeOutput{}, fmt.Errorf("%w: %w", addons.ErrActionFailed, err)
		}
		return api.ComposeOutput{}, err
	}
	return ParseOutput(text, cut), nil
}

// ParseOutput은 명령 출력을 결과로 바꾼다. 잘리지 않았으면 끝의 실패 표시를 찾는다(잘렸으면 끝을 읽지 못했으므로 성공으로
// 본다).
func ParseOutput(text string, cut bool) api.ComposeOutput {
	res := api.ComposeOutput{OK: true, Truncated: cut}
	if !cut {
		if loc := jobs.ComposeFailMarker.FindStringSubmatchIndex(text); loc != nil {
			res.OK = false
			if n, err := strconv.Atoi(text[loc[2]:loc[3]]); err == nil {
				res.ExitCode = &n
			}
			text = text[:loc[0]]
		}
	} else if i := strings.LastIndexByte(text, '\n'); i >= 0 {
		// 잘린 끝의 반쪽 줄은 버린다.
		text = text[:i+1]
	}
	res.Output = cleanText(strings.TrimRight(text, "\n")+"\n", 0)
	if strings.TrimSpace(res.Output) == "" {
		res.Output = ""
	}
	return res
}

// ansiPattern은 터미널 제어 순서(CSI·OSC)다. 색을 끄지 못한 출력(이미지 받기 진행 표시 등)에서 지운다.
var ansiPattern = regexp.MustCompile(`\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)`)

// cleanText는 화면에 보일 수 있게 출력을 다듬는다. 캐리지 리턴(진행 표시의 줄 덮어쓰기)은 줄 바꿈으로 바꾸고, 제어 순서와
// 줄 바꿈·탭이 아닌 제어 문자를 지우고, UTF-8이 아닌 바이트를 바꾼다. limit이 0보다 크면 그 바이트 수까지만 남긴다.
func cleanText(s string, limit int) string {
	s = strings.NewReplacer("\r\n", "\n", "\r", "\n").Replace(s)
	s = strings.ToValidUTF8(ansiPattern.ReplaceAllString(s, ""), "\uFFFD")
	s = strings.Map(func(r rune) rune {
		switch {
		case r == '\n' || r == '\t':
			return r
		case r < 0x20 || r == 0x7f:
			return -1
		}
		return r
	}, s)
	if limit > 0 && len(s) > limit {
		s = strings.ToValidUTF8(s[:limit], "")
	}
	return s
}
