// Package trustedbin은 정한 경로에서 믿을 수 있는 외부 실행 파일을 찾는다.
//
// maru(감지)와 권한 도우미(실행)가 같은 방법으로 찾는다. PATH를 검색하지 않고, 실행 파일과 그 위 디렉터리가 root
// 소유이고 그룹·기타 쓰기가 없을 때만 믿는다. 표준 라이브러리만 쓴다(도우미 실행 파일에도 링크된다).
package trustedbin

import (
	"cmp"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"syscall"
)

var (
	// ErrNotFound는 정한 경로에 실행 파일이 없다는 뜻이다(설치되지 않음).
	ErrNotFound = errors.New("executable not found")
	// ErrUntrusted는 실행 파일이 있지만 믿을 수 없다는 뜻이다(root 소유가 아니거나 다른 사용자가 쓸 수 있음).
	ErrUntrusted = errors.New("executable is not owned by root or is writable by others")
)

// Locator는 실행 파일 하나를 찾는 방법이다.
type Locator struct {
	// Paths는 차례로 볼 경로다.
	Paths []string
	// Dev는 개발 서버·테스트용이다. 켜면 소유자와 권한을 보지 않고 Paths의 첫 경로만 쓴다(가짜 실행 파일은 개발자
	// 소유다). 그 경로가 없으면 설치되지 않은 것으로 본다(실제 실행 파일로 넘어가지 않는다).
	Dev bool
	// Owner는 믿는 소유자 uid(운영은 0), Top은 위 디렉터리 검사를 멈추는 곳(비우면 /)이다. 테스트만 바꾼다.
	Owner uint32
	Top   string
}

// Find는 믿을 수 있는 실행 파일의 경로를 돌려준다. 심볼릭 링크는 따라간 뒤의 경로를 돌려주고 그 경로를 검사한다.
// 하나도 없으면 ErrNotFound, 처음 찾은 파일을 믿을 수 없으면 ErrUntrusted다(다음 경로로 넘어가지 않는다).
func (l Locator) Find() (string, error) {
	if l.Dev {
		if len(l.Paths) == 0 {
			return "", ErrNotFound
		}
		st, err := os.Stat(l.Paths[0])
		if err != nil || !st.Mode().IsRegular() {
			return "", ErrNotFound
		}
		return l.Paths[0], nil
	}
	for _, p := range l.Paths {
		if _, err := os.Lstat(p); errors.Is(err, fs.ErrNotExist) {
			continue
		} else if err != nil {
			return "", err
		}
		real, err := filepath.EvalSymlinks(p)
		if err != nil {
			return "", ErrUntrusted
		}
		if err := checkTrusted(real, l.Owner, cmp.Or(l.Top, "/")); err != nil {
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
