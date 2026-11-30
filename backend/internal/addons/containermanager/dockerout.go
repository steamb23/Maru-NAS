package containermanager

import (
	"net/http"
	"regexp"
	"strings"

	"maru/backend/internal/addons"
	"maru/backend/internal/api"
)

// 이미지·네트워크·볼륨 구역이 docker 명령의 실패를 화면에 보이는 공통 처리다.

// execFailureEnd는 OMV ExecException 문구 "Failed to execute command '<명령 줄>'[ with exit code '<n>']: <출력>"에서 명령
// 줄의 끝이다. 동기 실행(Process::execute)은 종료 코드를 넣고, 백그라운드 실행(execBgProc)은 넣지 않는다. OMV는 명령 줄을
// " 2>&1"로 끝내고(setRedirect2to1) 값은 escapeshellarg로 감싼다. 값 안의 '는 아래 꼴이 되므로 값 안에서는
// "2>&1'" 바로 뒤에 ": "나 " with exit code"가 올 수 없다. 그래서 처음 맞는 자리가 명령 줄의 끝이다.
//
//	'\''
var execFailureEnd = regexp.MustCompile(`2>&1'(?: with exit code '-?[0-9]+')?: `)

// execFailureCoded·execFailurePlain은 명령 줄에 " 2>&1"이 없을 때 쓰는 예비 꼴이다. 끝을 알 수 없으므로 뒤에서부터
// 찾는다(greedy). 앞에서 찾으면 비밀번호에 든 "': "가 escapeshellarg로 바뀐 아래 꼴에서 멈춰 명령 줄 뒷부분이 출력으로
// 남는다. 뒤에서 찾으면 docker 출력의 일부를 함께 떼어 낼 수는 있어도 명령 줄을 남기지는 않는다. 종료 코드가 있는 꼴을
// 먼저 본다.
//
//	'\'': <명령 줄의 나머지>
var (
	execFailureCoded = regexp.MustCompile(`(?s)^Failed to execute command '.*' with exit code '-?[0-9]+': `)
	execFailurePlain = regexp.MustCompile(`(?s)^Failed to execute command '.*': `)
)

// dockerOutput은 OMV ExecException 문구에서 명령 줄을 떼고 docker 출력만 남긴다. 그 꼴이 아니면 문구 그대로다. 명령 줄에는
// 입력 값(CIFS 비밀번호 등)이 들어 있으므로 화면에 보이기 전에 반드시 거친다.
func dockerOutput(msg string) string {
	if !strings.HasPrefix(msg, "Failed to execute command '") {
		return msg
	}
	for _, re := range []*regexp.Regexp{execFailureEnd, execFailureCoded, execFailurePlain} {
		if loc := re.FindStringIndex(msg); loc != nil {
			return msg[loc[1]:]
		}
	}
	return msg
}

// dockerRejected는 docker가 명령을 하지 않았다는 오류다(422 compose_rejected). docker 출력은 Detail에만 담는다
// (ActionError.Error()와 서버 로그에는 들어가지 않고, 감사 로그에는 코드가 남는다).
func dockerRejected(message, detail string) *addons.ActionError {
	return &addons.ActionError{
		Status:  http.StatusUnprocessableEntity,
		Code:    api.ErrComposeRejected,
		Message: message,
		Detail:  strings.TrimSpace(cleanText(detail, maxDetail)),
	}
}
