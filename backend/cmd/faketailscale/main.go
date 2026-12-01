// faketailscale은 개발 서버(make dev-fake)와 시험 전용 가짜 tailscale CLI다. 운영 바이너리에서 import하거나 설치하지
// 않는다.
//
// maru와 권한 도우미 worker는 CLI를 빈 환경 변수로 실행하므로 환경 변수로 설정을 받을 수 없다. 그래서 상태는 실행 파일
// 옆의 state.json에 두고, scripts/dev.sh가 빌드한 뒤 `tailscale fake-init <시나리오>`로 만든다
// (FAKETAILSCALE_SCENARIO). 시나리오는 scenarioNames에 있다.
//
// 흉내 내는 명령: status --json, get --json, dns status --json, serve status --json, funnel status --json,
// lock status --json, ping, up, down, logout, set. 출력 형식과 오류 문구는 Tailscale 1.104.7을 따르고, 기기·테일넷·
// 사용자 값은 모두 합성 값이다. 로그인 주소를 발급하면 loginDelay 뒤에 로그인을 마친 것으로 본다(브라우저에서 로그인한
// 셈이다).
package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"syscall"
	"time"
)

func main() {
	os.Exit(mainCode(os.Args[1:]))
}

func mainCode(args []string) int {
	exe, err := os.Executable()
	if err != nil {
		fmt.Fprintln(os.Stderr, "faketailscale:", err)
		return 1
	}
	dir := filepath.Dir(exe)
	if len(args) == 2 && args[0] == "fake-init" {
		st, err := newState(args[1], time.Now())
		if err == nil {
			err = saveState(dir, st)
		}
		if err != nil {
			fmt.Fprintln(os.Stderr, "faketailscale:", err)
			return 2
		}
		return 0
	}

	unlock, err := lockState(dir)
	if err != nil {
		fmt.Fprintln(os.Stderr, "faketailscale:", err)
		return 1
	}
	st, err := loadState(dir)
	if errors.Is(err, fs.ErrNotExist) {
		unlock()
		fmt.Fprintln(os.Stderr, "faketailscale: no state, run `tailscale fake-init <scenario>` first")
		return 1
	}
	if err != nil {
		unlock()
		fmt.Fprintln(os.Stderr, "faketailscale:", err)
		return 1
	}
	before, _ := json.Marshal(st)
	res := run(st, args, time.Now())
	if after, _ := json.Marshal(st); !bytes.Equal(before, after) {
		if err := saveState(dir, st); err != nil {
			unlock()
			fmt.Fprintln(os.Stderr, "faketailscale:", err)
			return 1
		}
	}
	// 기다리는 동안(로그인 대기, ping 간격) 다른 호출이 상태를 읽을 수 있게 잠금을 먼저 푼다.
	unlock()
	os.Stdout.Write(res.stdout)
	time.Sleep(res.wait)
	os.Stderr.Write(res.stderr)
	return res.code
}

const stateFile = "state.json"

func loadState(dir string) (*state, error) {
	b, err := os.ReadFile(filepath.Join(dir, stateFile))
	if err != nil {
		return nil, err
	}
	var st state
	if err := json.Unmarshal(b, &st); err != nil {
		return nil, fmt.Errorf("read %s: %w", stateFile, err)
	}
	if st.Prefs == nil {
		st.Prefs = defaultPrefs()
	}
	return &st, nil
}

// saveState는 같은 디렉터리의 임시 파일에 쓰고 이름을 바꾼다. 잠금 없이 읽는 쪽이 반쯤 쓴 파일을 보지 않게 한다.
func saveState(dir string, st *state) error {
	b, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".state-*")
	if err != nil {
		return err
	}
	if _, err := tmp.Write(append(b, '\n')); err != nil {
		tmp.Close()
		os.Remove(tmp.Name())
		return err
	}
	if err := tmp.Close(); err != nil {
		os.Remove(tmp.Name())
		return err
	}
	return os.Rename(tmp.Name(), filepath.Join(dir, stateFile))
}

// lockState는 maru의 읽기와 도우미의 쓰기가 상태를 동시에 고치지 않게 잠근다.
func lockState(dir string) (func(), error) {
	f, err := os.OpenFile(filepath.Join(dir, "state.lock"), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX); err != nil {
		f.Close()
		return nil, err
	}
	return func() {
		syscall.Flock(int(f.Fd()), syscall.LOCK_UN)
		f.Close()
	}, nil
}
