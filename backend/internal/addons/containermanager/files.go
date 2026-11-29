package containermanager

import (
	"context"
	"errors"
	"log"
	"net/http"
	"regexp"
	"strings"
	"unicode"

	"maru/backend/internal/addons"
	"maru/backend/internal/api"
)

// readFile은 compose 파일 하나의 내용이다(GET ?file=<uuid>).
func readFile(ctx context.Context, rpc addons.RPCCaller, uuid string) (api.ComposeFileResponse, error) {
	f, err := getFile(ctx, rpc, uuid)
	if err != nil {
		return api.ComposeFileResponse{}, err
	}
	return api.ComposeFileResponse{
		AddonSources: api.AddonSources{Sources: []string{Source}},
		UUID:         f.UUID,
		Name:         f.Name,
		Description:  f.Description,
		Body:         f.Body,
		Env:          f.Env,
		Override:     f.Override,
	}, nil
}

// readGlobalEnv는 global.env다(GET ?view=global-env).
func readGlobalEnv(ctx context.Context, rpc addons.RPCCaller) (api.ComposeGlobalEnvResponse, error) {
	var g struct {
		Enabled   bool   `json:"enabled"`
		GlobalEnv string `json:"globalenv"`
	}
	if err := addons.CallInto(ctx, rpc, "Compose", "getGlobalEnv", nil, &g); err != nil {
		return api.ComposeGlobalEnvResponse{}, err
	}
	return api.ComposeGlobalEnvResponse{
		AddonSources: api.AddonSources{Sources: []string{Source}},
		Enabled:      g.Enabled,
		Body:         g.GlobalEnv,
	}, nil
}

// namePattern은 새 compose 파일 이름이다. 이름은 compose 공유 폴더 아래 폴더 이름과 docker compose 프로젝트 이름이 된다.
// 프로젝트 이름 규칙(소문자, 숫자, '-', '_', 소문자나 숫자로 시작)을 따르게 해 경로 문자('/', '..')와 대소문자만 다른
// 두 이름(compose가 같은 프로젝트로 본다)을 막는다. OMV는 이름이 비지 않았는지만 본다.
var namePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,63}$`)

// ValidName은 name이 새 compose 파일 이름으로 쓸 수 있는 형식인지다.
func ValidName(name string) bool { return namePattern.MatchString(name) }

// checkFileInput은 저장할 내용을 검사한다. 설명은 OMV가 compose 파일 첫머리 주석 한 줄에 그대로 쓰므로 제어 문자(줄
// 바꿈)를 받지 않는다(받으면 다음 줄이 YAML이 된다). 본문은 비어 있지 않아야 하고, 어느 것에도 NUL을 받지 않는다.
func checkFileInput(in api.ComposeFileInput) bool {
	if len(in.Description) > maxDescription || strings.IndexFunc(in.Description, unicode.IsControl) >= 0 {
		return false
	}
	if strings.TrimSpace(in.Body) == "" {
		return false
	}
	for _, s := range []string{in.Body, in.Env, in.Override} {
		if len(s) > maxFileBytes || strings.ContainsRune(s, 0) {
			return false
		}
	}
	return true
}

// setFileParams는 Compose.setFile 파라미터다(rpc.compose.setfile: 일곱 필드 모두 필수, 수정할 때는 uuid). showenv·
// showoverride는 워크벤치 편집 화면이 그 칸을 펼칠지다. 내용이 있으면 켜서 워크벤치에서도 보이게 한다.
func setFileParams(uuid, name string, in api.ComposeFileInput, showEnv, showOverride bool) map[string]any {
	return map[string]any{
		"uuid":         uuid,
		"name":         name,
		"description":  in.Description,
		"body":         in.Body,
		"showenv":      showEnv || in.Env != "",
		"env":          in.Env,
		"showoverride": showOverride || in.Override != "",
		"override":     in.Override,
	}
}

// rejected는 OMV가 저장을 거절한 예외를 화면이 보일 수 있는 오류로 바꾼다. 검사 실패 문구(docker compose config의
// 출력)에는 환경 변수 값이 들어 있을 수 있으므로 Detail에만 담는다(ActionError.Error()와 서버 로그에는 들어가지 않는다).
func rejected(err error) error {
	if !omvRefused(err) {
		return err
	}
	return &addons.ActionError{
		Status:  http.StatusUnprocessableEntity,
		Code:    api.ErrComposeRejected,
		Message: "OMV did not save the compose file",
		Detail:  cleanText(omvMessage(err), maxDetail),
	}
}

// maxDetail은 거절 문구의 상한이다.
const maxDetail = 16 << 10

// createFile은 새 compose 파일을 만드는 조작이다. 결과는 새 uuid다.
func createFile(cache *addons.SharedCache[api.ComposeProjectsResponse]) func(context.Context, addons.ActionRequest) (any, error) {
	return func(ctx context.Context, req addons.ActionRequest) (any, error) {
		var in api.ComposeFileInput
		if req.Target != "" || decodeInput(req.Input, &in) != nil || !ValidName(in.Name) || !checkFileInput(in) {
			return nil, addons.ErrInvalidTarget
		}
		// 같은 이름은 OMV도 거절하지만 문구(번역됨)가 아니라 코드로 알리려고 먼저 본다. 대소문자만 다른 옛 이름도 막는다.
		list, err := readList(ctx, req.RPC)
		if err != nil {
			return nil, err
		}
		for _, p := range list.Projects {
			if strings.EqualFold(p.Name, in.Name) {
				return nil, &addons.ActionError{Status: http.StatusConflict, Code: api.ErrComposeNameTaken, Message: "a compose file with this name exists"}
			}
		}
		defer cache.Invalidate()
		var saved struct {
			UUID string `json:"uuid"`
		}
		if err := addons.CallInto(ctx, req.RPC, "Compose", "setFile", setFileParams(newObjectUUID, in.Name, in, false, false), &saved); err != nil {
			return nil, rejected(err)
		}
		if !validUUID(saved.UUID) {
			return nil, errors.New("container-manager: setFile returned no uuid")
		}
		return api.ComposeCreated{UUID: saved.UUID}, nil
	}
}

// saveFile은 있는 compose 파일을 고쳐 저장하는 조작이다. 이름은 OMV에 있는 값을 쓴다(입력의 이름은 비어 있거나 같아야
// 한다). OMV가 이름을 바꾸면 새 폴더에 파일을 쓰고 돌던 스택은 옛 폴더에 남기 때문이다.
func saveFile(cache *addons.SharedCache[api.ComposeProjectsResponse]) func(context.Context, addons.ActionRequest) error {
	return func(ctx context.Context, req addons.ActionRequest) error {
		var in api.ComposeFileInput
		if decodeInput(req.Input, &in) != nil || !checkFileInput(in) {
			return addons.ErrInvalidTarget
		}
		cur, err := getFile(ctx, req.RPC, req.Target)
		if err != nil {
			return err
		}
		if in.Name != "" && in.Name != cur.Name {
			return addons.ErrInvalidTarget
		}
		defer cache.Invalidate()
		_, err = req.RPC.Call(ctx, "Compose", "setFile", setFileParams(req.Target, cur.Name, in, cur.ShowEnv, cur.ShowOverride))
		return rejected(err)
	}
}

// deleteFile은 compose 파일을 지우는 조작이다. OMV가 먼저 docker compose down을 끝까지 실행하므로, 다른 작업(compose
// 명령, 시스템 업데이트의 Docker 재시작)과 겹치지 않게 서버 백그라운드 작업이 진행 중이면 거절한다. 지운 뒤 compose
// 모듈을 적용한다(applyCompose).
func deleteFile(cache *addons.SharedCache[api.ComposeProjectsResponse]) func(context.Context, addons.ActionRequest) error {
	return func(ctx context.Context, req addons.ActionRequest) error {
		if req.Jobs != nil && req.Jobs.Busy() {
			return errJobBusy
		}
		if _, err := getFile(ctx, req.RPC, req.Target); err != nil {
			return err
		}
		defer cache.Invalidate()
		return applyCompose(ctx, req.RPC, "delete", func(ctx context.Context) error {
			_, err := req.RPC.Call(ctx, "Compose", "deleteFile", map[string]string{"uuid": req.Target})
			return rejected(err)
		})
	}
}

// applyCompose는 compose 모듈을 적용 대기로 남기는 OMV 호출(change)을 하고 적용까지 한다. Compose.deleteFile(설정 객체
// 삭제)과 setGlobalEnv(전역 환경 변수 수정)는 compose 모듈을 적용 대기로 표시하고 적용하지 않으므로(compose 플러그인
// 8.2, 워크벤치에서 해도 같다) 그대로 두면 워크벤치에 적용 대기 알림이 남는다. 새 파일의 setFile은 플러그인이 스스로
// 적용한다.
//
// 흐름은 addons.ApplyChange다: 적용 대기가 이미 있으면(남이 만든 변경) 아무것도 하지 않고 409 config_dirty, 아니면
// change 뒤에 적용 대기 모듈(이번 변경의 compose)만 배포한다. compose 모듈을 배포하면 salt가 compose 파일을 모두 설정
// DB의 내용으로 다시 쓰고, compose 설정이 바뀌었으면 Docker를 다시 시작할 수 있다. 그래서 남이 만든 변경을 대신
// 배포하지 않는다. change가 성공한 뒤 적용이 실패하면 바뀐 내용은 그대로 적용 대기로 남으므로 compose_not_applied다.
func applyCompose(ctx context.Context, rpc addons.RPCCaller, what string, change func(context.Context) error) error {
	changed := false
	err := addons.ApplyChange(ctx, rpc, func(ctx context.Context) (bool, error) {
		if err := change(ctx); err != nil {
			return false, err
		}
		changed = true
		return true, nil
	})
	if err == nil || !changed {
		return err
	}
	// 적용 실패 문구(salt 출력)에는 compose 파일 내용이 섞일 수 있으므로 종류만 남긴다.
	reason := "failed"
	if errors.Is(err, addons.ErrActionTimeout) {
		reason = "timed out"
	}
	log.Printf("container-manager: %s: applying the compose module %s", what, reason)
	return &addons.ActionError{
		Status:  http.StatusBadGateway,
		Code:    api.ErrComposeNotApplied,
		Message: "the change was made but omv did not apply the compose module",
	}
}

// importFile은 compose 폴더에 있는 파일 내용으로 OMV 설정 DB를 바꾸는 조작이다(워크벤치의 "Sync changes from file").
// 파일을 직접 고친 뒤 쓴다.
func importFile(cache *addons.SharedCache[api.ComposeProjectsResponse]) func(context.Context, addons.ActionRequest) error {
	return func(ctx context.Context, req addons.ActionRequest) error {
		if _, err := getFile(ctx, req.RPC, req.Target); err != nil {
			return err
		}
		defer cache.Invalidate()
		_, err := req.RPC.Call(ctx, "Compose", "importChanges", map[string]string{"uuid": req.Target})
		return rejected(err)
	}
}

// saveGlobalEnv는 global.env를 저장하는 조작이다. 저장한 뒤 compose 모듈을 적용한다(applyCompose).
func saveGlobalEnv(ctx context.Context, req addons.ActionRequest) error {
	var in api.ComposeGlobalEnvInput
	if req.Target != "" || decodeInput(req.Input, &in) != nil || len(in.Body) > maxFileBytes || strings.ContainsRune(in.Body, 0) {
		return addons.ErrInvalidTarget
	}
	return applyCompose(ctx, req.RPC, "global-env-save", func(ctx context.Context) error {
		_, err := req.RPC.Call(ctx, "Compose", "setGlobalEnv", map[string]any{"enabled": in.Enabled, "globalenv": in.Body})
		return rejected(err)
	})
}
