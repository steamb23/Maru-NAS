// Package tailscalecli는 tailscale CLI 실행 파일을 찾고 실행한다.
//
// maru(읽기 명령, 서비스 사용자)와 권한 도우미 worker(쓰기 명령, root)가 함께 쓴다. PATH를 검색하지 않고 정한
// 경로만 보며, 실행 파일과 그 디렉터리가 root 소유이고 그룹·기타 쓰기가 없을 때만 믿는다. 실행은 셸 없이, 빈 환경
// 변수와 시간 제한, 출력 상한을 두고 한다. 표준 라이브러리만 쓴다(도우미 실행 파일에도 링크된다).
package tailscalecli

import (
	"bytes"
	"cmp"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"time"
)

// Paths는 tailscale CLI를 찾는 경로다(Debian 패키지, 손으로 설치한 실행 파일 순서).
var Paths = []string{"/usr/bin/tailscale", "/usr/local/bin/tailscale"}

var (
	// ErrNotFound는 정한 경로에 실행 파일이 없다는 뜻이다(Tailscale이 설치되지 않음).
	ErrNotFound = errors.New("tailscale cli not found")
	// ErrUntrusted는 실행 파일이 있지만 믿을 수 없다는 뜻이다(root 소유가 아니거나 다른 사용자가 쓸 수 있음).
	ErrUntrusted = errors.New("tailscale cli is not owned by root or is writable by others")
)

// Locator는 CLI 실행 파일을 찾는 방법이다. 0값은 Default와 같다.
type Locator struct {
	// Paths는 차례로 볼 경로다. 비우면 Paths를 쓴다.
	Paths []string
	// Dev는 개발 서버·테스트용이다. 켜면 소유자와 권한을 보지 않고 Paths의 첫 경로만 쓴다(가짜 CLI는 개발자 소유다).
	Dev bool

	// owner는 믿는 소유자 uid(운영은 0), top은 위 디렉터리 검사를 멈추는 곳(비우면 /)이다. 테스트만 바꾼다.
	owner uint32
	top   string
}

// Default는 운영에서 쓰는 Locator다.
var Default = Locator{}

// DevLocator는 path 하나만 보는 개발용 Locator다. path가 없으면 설치되지 않은 것으로 본다(실제 CLI로 넘어가지 않는다).
func DevLocator(path string) Locator { return Locator{Paths: []string{path}, Dev: true} }

// Find는 믿을 수 있는 실행 파일의 경로를 돌려준다. 심볼릭 링크는 따라간 뒤의 경로를 돌려주고 그 경로를 검사한다.
// 하나도 없으면 ErrNotFound, 처음 찾은 파일을 믿을 수 없으면 ErrUntrusted다(다음 경로로 넘어가지 않는다).
func (l Locator) Find() (string, error) {
	paths := l.Paths
	if len(paths) == 0 {
		paths = Paths
	}
	if l.Dev {
		p := paths[0]
		st, err := os.Stat(p)
		if err != nil || !st.Mode().IsRegular() {
			return "", ErrNotFound
		}
		return p, nil
	}
	for _, p := range paths {
		if _, err := os.Lstat(p); errors.Is(err, fs.ErrNotExist) {
			continue
		} else if err != nil {
			return "", err
		}
		real, err := filepath.EvalSymlinks(p)
		if err != nil {
			return "", ErrUntrusted
		}
		if err := checkTrusted(real, l.owner, cmp.Or(l.top, "/")); err != nil {
			return "", err
		}
		return real, nil
	}
	return "", ErrNotFound
}

// checkTrusted는 path가 owner 소유의 실행할 수 있는 일반 파일이고, 그 파일과 top까지의 위 디렉터리 모두 그룹·기타
// 쓰기가 없고 owner 소유인지 본다.
func checkTrusted(path string, owner uint32, top string) error {
	st, err := os.Stat(path)
	if err != nil {
		return ErrUntrusted
	}
	if !st.Mode().IsRegular() || st.Mode().Perm()&0o111 == 0 || !ownedSafely(st, owner) {
		return ErrUntrusted
	}
	for dir := filepath.Dir(path); ; dir = filepath.Dir(dir) {
		st, err := os.Stat(dir)
		if err != nil || !st.IsDir() || !ownedSafely(st, owner) {
			return ErrUntrusted
		}
		if dir == top || dir == "/" {
			return nil
		}
	}
}

// ownedSafely는 st가 owner 소유이고 그룹·기타 쓰기가 없는지다.
func ownedSafely(st fs.FileInfo, owner uint32) bool {
	sys, ok := st.Sys().(*syscall.Stat_t)
	return ok && sys.Uid == owner && st.Mode().Perm()&0o022 == 0
}

// Output은 CLI 실행 결과다. 종료 코드가 0이 아니어도 오류가 아니다(tailscale은 결과가 있어도 1로 끝날 때가 있다).
type Output struct {
	Stdout []byte
	// Stderr는 앞 MaxStderr 바이트다. 로그인 주소가 섞일 수 있으므로 부른 쪽이 기록할지 정한다.
	Stderr []byte
	Code   int
}

// MaxStderr는 Output.Stderr에 담는 최대 바이트다.
const MaxStderr = 4 << 10

var (
	// ErrTooLarge는 stdout이 상한을 넘었다는 뜻이다.
	ErrTooLarge = errors.New("tailscale cli output is too large")
	// ErrTimeout은 시간 제한 안에 끝나지 않아 실행을 멈췄다는 뜻이다.
	ErrTimeout = errors.New("tailscale cli timed out")
)

// Run은 path를 args로 실행한다. 셸을 거치지 않고, 환경 변수는 비우고, 표준 입력은 /dev/null이다. stdout이
// limit 바이트를 넘으면 ErrTooLarge, ctx가 끝나면 ErrTimeout이다. 실행하지 못하면 그 오류다.
func Run(ctx context.Context, path string, args []string, limit int) (Output, error) {
	cmd := exec.CommandContext(ctx, path, args...)
	cmd.Env = []string{}
	cmd.Dir = "/"
	stdout := &capped{max: limit}
	stderr := &capped{max: MaxStderr}
	cmd.Stdout, cmd.Stderr = stdout, stderr
	cmd.WaitDelay = 2 * time.Second
	err := cmd.Run()
	out := Output{Stdout: stdout.buf.Bytes(), Stderr: stderr.buf.Bytes()}
	if ctx.Err() != nil {
		return out, ErrTimeout
	}
	if stdout.over {
		return out, ErrTooLarge
	}
	var exit *exec.ExitError
	switch {
	case err == nil:
	case errors.As(err, &exit) && exit.ExitCode() >= 0:
		out.Code = exit.ExitCode()
	default:
		return out, fmt.Errorf("run tailscale: %w", err)
	}
	return out, nil
}

// capped는 max 바이트까지만 받는 버퍼다. 넘으면 over를 켜고 나머지는 버린다(쓰기는 실패시키지 않는다).
type capped struct {
	buf  bytes.Buffer
	max  int
	over bool
}

func (c *capped) Write(p []byte) (int, error) {
	if room := c.max - c.buf.Len(); len(p) > room {
		c.buf.Write(p[:max(room, 0)])
		c.over = true
		return len(p), nil
	}
	return c.buf.Write(p)
}

var _ io.Writer = (*capped)(nil)

// FirstLine은 b의 첫 줄을 n 바이트까지 돌려준다(로그용, 앞뒤 공백 제거).
func FirstLine(b []byte, n int) string {
	line, _, _ := bytes.Cut(bytes.TrimSpace(b), []byte("\n"))
	if len(line) > n {
		line = line[:n]
	}
	return string(bytes.TrimSpace(line))
}

// DaemonDown은 CLI의 stderr가 tailscaled에 닿지 못했다는 문구인지다(소켓이 없거나 데몬이 멈춤).
func DaemonDown(stderr []byte) bool {
	return bytes.Contains(stderr, []byte("failed to connect to local tailscaled")) ||
		bytes.Contains(stderr, []byte("doesn't appear to be running"))
}
