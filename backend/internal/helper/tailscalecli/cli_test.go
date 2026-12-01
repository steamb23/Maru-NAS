package tailscalecli

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// testLocator는 dir 아래의 paths를 이 테스트 사용자 소유로 믿는 Locator다(dir까지만 위 디렉터리를 본다).
func testLocator(dir string, paths ...string) Locator {
	full := make([]string, len(paths))
	for i, p := range paths {
		full[i] = filepath.Join(dir, p)
	}
	return Locator{Paths: full, owner: uint32(os.Getuid()), top: dir}
}

func writeExec(t *testing.T, path, body string, mode os.FileMode) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(body), mode); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, mode); err != nil {
		t.Fatal(err)
	}
}

func TestFind(t *testing.T) {
	dir := t.TempDir()
	// 둘 다 없으면 설치되지 않음이다.
	if _, err := testLocator(dir, "bin/tailscale", "local/bin/tailscale").Find(); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing: %v", err)
	}
	// 두 번째 경로만 있으면 그것을 쓴다.
	second := filepath.Join(dir, "local/bin/tailscale")
	writeExec(t, second, "#!/bin/sh\n", 0o755)
	if got, err := testLocator(dir, "bin/tailscale", "local/bin/tailscale").Find(); err != nil || got != second {
		t.Fatalf("second: %q %v", got, err)
	}
	// 첫 경로가 있지만 다른 사용자가 쓸 수 있으면 믿지 않고, 다음 경로로 넘어가지도 않는다.
	first := filepath.Join(dir, "bin/tailscale")
	writeExec(t, first, "#!/bin/sh\n", 0o757)
	if _, err := testLocator(dir, "bin/tailscale", "local/bin/tailscale").Find(); !errors.Is(err, ErrUntrusted) {
		t.Fatalf("writable: %v", err)
	}
	// 실행 권한이 없어도 믿지 않는다.
	writeExec(t, first, "#!/bin/sh\n", 0o644)
	if _, err := testLocator(dir, "bin/tailscale").Find(); !errors.Is(err, ErrUntrusted) {
		t.Fatalf("not executable: %v", err)
	}
	// 그룹이 쓸 수 있는 디렉터리 안의 파일은 바꿔치기될 수 있다.
	writeExec(t, first, "#!/bin/sh\n", 0o755)
	if err := os.Chmod(filepath.Dir(first), 0o775); err != nil {
		t.Fatal(err)
	}
	if _, err := testLocator(dir, "bin/tailscale").Find(); !errors.Is(err, ErrUntrusted) {
		t.Fatalf("writable dir: %v", err)
	}
	if err := os.Chmod(filepath.Dir(first), 0o755); err != nil {
		t.Fatal(err)
	}
	if got, err := testLocator(dir, "bin/tailscale").Find(); err != nil || got != first {
		t.Fatalf("first: %q %v", got, err)
	}
	// 심볼릭 링크는 따라간 경로를 돌려주고 그 경로를 검사한다.
	link := filepath.Join(dir, "link/tailscale")
	if err := os.MkdirAll(filepath.Dir(link), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(first, link); err != nil {
		t.Fatal(err)
	}
	if got, err := testLocator(dir, "link/tailscale").Find(); err != nil || got != first {
		t.Fatalf("symlink: %q %v", got, err)
	}
	// 디렉터리는 실행 파일이 아니다.
	if _, err := testLocator(dir, "bin").Find(); !errors.Is(err, ErrUntrusted) {
		t.Fatalf("dir: %v", err)
	}
	// 운영 Locator는 root 소유만 믿으므로 이 테스트 사용자의 파일은 믿지 않는다.
	if os.Getuid() != 0 {
		if _, err := (Locator{Paths: []string{first}}).Find(); !errors.Is(err, ErrUntrusted) {
			t.Fatalf("default owner: %v", err)
		}
	}
}

func TestDevLocator(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "tailscale")
	// 개발용은 그 경로 하나만 본다. 없으면 실제 CLI로 넘어가지 않고 설치되지 않음이다.
	if _, err := DevLocator(path).Find(); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing: %v", err)
	}
	writeExec(t, path, "#!/bin/sh\n", 0o775)
	if got, err := DevLocator(path).Find(); err != nil || got != path {
		t.Fatalf("dev: %q %v", got, err)
	}
}

func TestRun(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "tailscale")
	// 인자를 한 줄에 하나씩, 환경 변수 수를 마지막 줄에 찍고, 오류 출력과 종료 코드를 남긴다.
	writeExec(t, path, `#!/bin/sh
for a in "$@"; do echo "arg:$a"; done
echo "env:$(env | wc -l)"
echo "warn" >&2
exit 3
`, 0o755)
	out, err := Run(context.Background(), path, []string{"set", "--hostname=a b", "$(x)"}, 1<<10)
	if err != nil {
		t.Fatal(err)
	}
	want := "arg:set\narg:--hostname=a b\narg:$(x)\n"
	if !strings.HasPrefix(string(out.Stdout), want) || out.Code != 3 || string(out.Stderr) != "warn\n" {
		t.Fatalf("out %q stderr %q code %d", out.Stdout, out.Stderr, out.Code)
	}
	// sh가 스스로 넣는 PWD 등 말고는 환경 변수를 넘기지 않는다.
	t.Setenv("MARU_SECRET_TEST", "x")
	out, _ = Run(context.Background(), path, nil, 1<<10)
	if strings.Contains(string(out.Stdout), "MARU_SECRET_TEST") {
		t.Fatalf("env leaked: %q", out.Stdout)
	}

	// 출력 상한
	writeExec(t, path, "#!/bin/sh\nhead -c 5000 /dev/zero\n", 0o755)
	if _, err := Run(context.Background(), path, nil, 100); !errors.Is(err, ErrTooLarge) {
		t.Fatalf("limit: %v", err)
	}
	// 시간 제한
	writeExec(t, path, "#!/bin/sh\nexec sleep 10\n", 0o755)
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	if _, err := Run(ctx, path, nil, 100); !errors.Is(err, ErrTimeout) {
		t.Fatalf("timeout: %v", err)
	}
}

func TestFirstLine(t *testing.T) {
	if got := FirstLine([]byte("\n  first line  \nsecond"), 100); got != "first line" {
		t.Fatalf("%q", got)
	}
	if got := FirstLine([]byte("abcdef"), 3); got != "abc" {
		t.Fatalf("%q", got)
	}
}
