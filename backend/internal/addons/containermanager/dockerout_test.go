package containermanager

import (
	"errors"
	"net/http"
	"testing"

	"maru/backend/internal/addons"
	"maru/backend/internal/api"
)

func TestDockerOutput(t *testing.T) {
	cases := map[string]string{
		// 백그라운드 실행(execBgProc)은 종료 코드가 없다.
		"Failed to execute command 'export LANG=C.UTF-8; docker image rm 'example/web:1.0' 2>&1': Error response from daemon: conflict": "Error response from daemon: conflict",
		// 동기 실행(Process::execute)은 종료 코드가 있다.
		"Failed to execute command 'docker image inspect 'x' 2>&1' with exit code '1': Error: No such image: x\nsecond line": "Error: No such image: x\nsecond line",
		// 값 안의 "2>&1'"와 ": "는 escapeshellarg 꼴('\'')이라 명령 줄의 끝으로 보지 않는다.
		"Failed to execute command 'docker volume create --opt 'o=password=a2>&1'\\'': b' 'v' 2>&1' with exit code '1': boom": "boom",
		// 리디렉션이 없는 명령 줄.
		"Failed to execute command 'docker network rm 'n'': Error response from daemon: busy": "Error response from daemon: busy",
		// 리디렉션이 없을 때 값 안의 "': "(escapeshellarg 꼴 '\'': )에서 멈추면 비밀번호 뒷부분이 남으므로 뒤에서부터 찾는다.
		"Failed to execute command 'docker volume create --opt 'o=password=ab'\\'': SECRET' 'v'' with exit code '1': boom": "boom",
		"Failed to execute command 'docker volume create --opt 'o=password=ab'\\'': SECRET' 'v'': boom":                    "boom",
		"Something else": "Something else",
		"":               "",
	}
	for in, want := range cases {
		if got := dockerOutput(in); got != want {
			t.Errorf("dockerOutput(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestDockerRejected(t *testing.T) {
	var err error = dockerRejected("docker did not run", "  output\x00  ")
	var ae *addons.ActionError
	if !errors.As(err, &ae) || ae.Status != http.StatusUnprocessableEntity || ae.Code != api.ErrComposeRejected {
		t.Fatalf("err = %#v", err)
	}
	if ae.Error() != "docker did not run" {
		t.Errorf("Error() = %q (detail must not be in the message)", ae.Error())
	}
	if ae.Detail == "" || ae.Detail[0] == ' ' {
		t.Errorf("detail = %q", ae.Detail)
	}
}
