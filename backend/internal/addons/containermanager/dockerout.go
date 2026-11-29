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
// " 2>&1"로 끝내고(setRedirect2to1) 값은 escapeshellarg로 감싸므로(값 안의 '는 '\”가 된다), 값 안에서는 "2>&1'" 바로
// 뒤에 ": "나 " with exit code"가 올 수 없다. 그래서 처음 맞는 자리가 명령 줄의 끝이다.
var execFailureEnd = regexp.MustCompile(`2>&1'(?: with exit code '-?[0-9]+')?: `)

// execFailurePlain은 리디렉션이 없는 명령 줄의 같은 문구다.
var execFailurePlain = regexp.MustCompile(`(?s)^Failed to execute command '.*?'(?: with exit code '-?[0-9]+')?: (.*)$`)

// dockerOutput은 OMV ExecException 문구에서 명령 줄을 떼고 docker 출력만 남긴다. 그 꼴이 아니면 문구 그대로다. 명령 줄에는
// 입력 값(CIFS 비밀번호 등)이 들어 있으므로 화면에 보이기 전에 반드시 거친다.
func dockerOutput(msg string) string {
	if !strings.HasPrefix(msg, "Failed to execute command '") {
		return msg
	}
	if loc := execFailureEnd.FindStringIndex(msg); loc != nil {
		return msg[loc[1]:]
	}
	if m := execFailurePlain.FindStringSubmatch(msg); m != nil {
		return m[1]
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
