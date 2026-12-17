package addons

import (
	"context"
	"errors"
	"fmt"

	"maru/backend/internal/api"
	"maru/backend/internal/helper/proto"
	"maru/backend/internal/helper/scan"
	"maru/backend/internal/helper/tailscalecli"
)

// ToolFinder는 외부 실행 파일을 찾는다. 믿을 수 있는 실행 파일이 있으면 그 경로, 아니면 오류다.
type ToolFinder func() (string, error)

// knownTools는 manifest의 requires.tools에 쓸 수 있는 외부 실행 파일이다(이름 → 운영에서 찾는 방법). 감지 결과는
// Detector.Plugins()에 이 이름으로 함께 담긴다(OMV 플러그인 패키지 이름과 겹치지 않는다). 새 도구를 쓰는 내장 애드온을
// 만들 때 추가하고, 애드온이 그 도구를 실행할 때도 같은 방법(Detector.SetTool로 바꾼 것 포함)으로 찾는다.
var knownTools = map[string]ToolFinder{
	"tailscale": tailscalecli.Default.Find,
	"ncdu":      scan.Ncdu.Find,
}

// IsKnownTool은 name이 knownTools에 있는지다.
func IsKnownTool(name string) bool {
	_, ok := knownTools[name]
	return ok
}

// RootCaller는 조작이 manifest의 root에 밝힌 권한 도우미 root 연산을 부르는 입구다. 서버가 요청한 세션의 도우미
// 티켓에 묶어 만든다(애드온은 티켓을 받지 않는다). 연산과 인자의 검사는 도우미가 다시 한다.
//
// 세션·상승 문제는 *ActionError로 돌려준다: 상승하지 않음 403 elevation_required, 상승할 수 없는 계정 403
// elevation_not_allowed, 도우미 없음 503 helper_unavailable, 티켓 없음 409 helper_reauth. 연산이 실패하면 그 코드의
// *ActionError다(tailscale_failed 502, tailscale_unavailable 503 등). 선언하지 않은 연산은 ErrRootNotDeclared다.
type RootCaller interface {
	Run(ctx context.Context, action string, params, out any) error
}

// ErrRootNotDeclared는 조작이 manifest의 root에 밝히지 않은 연산을 부르려 했다는 뜻이다(프로그래밍 오류).
var ErrRootNotDeclared = errors.New("root action is not declared by this addon")

// validateRoot는 manifest의 root가 도우미의 root 범위 연산(신원 확인 id 제외)이고 겹치지 않는지 본다. 패키지는 root
// 연산을 쓸 수 없다.
func validateRoot(a Addon) error {
	if len(a.Manifest.Root) > 0 && a.Kind == KindPackage {
		return errors.New("package addons must not declare root actions")
	}
	seen := make(map[string]bool)
	for _, op := range a.Manifest.Root {
		if op == proto.ActionID || !proto.Allowed(proto.ScopeRoot, op) {
			return fmt.Errorf("unknown root action %q", op)
		}
		if seen[op] {
			return fmt.Errorf("root action %q declared twice", op)
		}
		seen[op] = true
	}
	return nil
}

// validateTools는 requires.tools가 knownTools에 있는지 본다. 패키지는 도구를 요구할 수 없다(실행할 길이 없다).
func validateTools(req api.Requirements, kind Kind) error {
	if len(req.Tools) > 0 && kind == KindPackage {
		return errors.New("package addons must not require tools")
	}
	for _, t := range req.Tools {
		if !IsKnownTool(t) {
			return fmt.Errorf("unknown tool %q (add it to knownTools)", t)
		}
	}
	return nil
}
