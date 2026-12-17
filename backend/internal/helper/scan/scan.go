package scan

import (
	"bufio"
	"cmp"
	"context"
	"errors"
	"io"
	"net"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"

	"maru/backend/internal/helper/proto"
	"maru/backend/internal/helper/trustedbin"
)

// Ncdu는 운영에서 ncdu를 찾는 방법이다. 감지(capability)와 실행이 함께 쓴다.
var Ncdu = trustedbin.Locator{Paths: []string{"/usr/bin/ncdu", "/usr/local/bin/ncdu"}}

const (
	// keepAliveEvery는 ncdu가 출력을 내지 않는 동안 살아 있다고 알리는 간격이다.
	keepAliveEvery = 15 * time.Second
	// niceness는 ncdu의 CPU 우선순위다. 디스크 우선순위는 유휴 등급이다.
	niceness = 10
)

// Config는 스캔 설정이다. 빈 값은 기본값을 쓴다. 개발 서버와 테스트가 바꾼다.
type Config struct {
	// Ncdu는 실행 파일을 찾는 방법이다. Paths가 비면 패키지 변수 Ncdu다.
	Ncdu trustedbin.Locator
	// MountInfo는 마운트 목록을 연다.
	MountInfo func() (io.ReadCloser, error)
	// System은 시스템 디스크의 맨 위(기본 /), SrvDir은 데이터 디스크가 마운트되는 폴더(기본 /srv)다.
	System string
	SrvDir string
	// Passwd는 시스템 디스크에서 뺄 홈 폴더를 찾는 계정 파일이다(기본 /etc/passwd).
	Passwd string
}

func (c Config) withDefaults() Config {
	if len(c.Ncdu.Paths) == 0 {
		c.Ncdu = Ncdu
	}
	if c.MountInfo == nil {
		c.MountInfo = func() (io.ReadCloser, error) { return os.Open("/proc/self/mountinfo") }
	}
	c.System = cmp.Or(c.System, "/")
	c.SrvDir = cmp.Or(c.SrvDir, "/srv")
	c.Passwd = cmp.Or(c.Passwd, "/etc/passwd")
	return c
}

func (c Config) mounts() ([]Mount, error) {
	r, err := c.MountInfo()
	if err != nil {
		return nil, err
	}
	defer r.Close()
	return ParseMounts(r)
}

// OpenDir은 기준 폴더 base 안의 폴더 rel을 심볼릭 링크를 따라가지 않고 연다(O_PATH). base까지의 경로는 믿는 값이다.
// ncdu는 인자로 받은 경로의 링크를 따라가므로, 링크로 바꿔 둔 폴더가 다른 곳을 가리키지 못하게 여기서 막는다.
func OpenDir(base, rel string) (*os.File, error) {
	const flags = syscall.O_DIRECTORY | syscall.O_CLOEXEC | oPath
	fd, err := syscall.Open(base, flags, 0)
	if err != nil {
		return nil, err
	}
	if rel != "" && rel != "." {
		for name := range strings.SplitSeq(rel, "/") {
			if name == "" || name == "." || name == ".." {
				syscall.Close(fd)
				return nil, proto.NewError(proto.CodeBadRequest)
			}
			next, err := syscall.Openat(fd, name, flags|syscall.O_NOFOLLOW, 0)
			syscall.Close(fd)
			if err != nil {
				return nil, err
			}
			fd = next
		}
	}
	return os.NewFile(uintptr(fd), "scan"), nil
}

// oPath는 O_PATH다. syscall 패키지에 없다.
const oPath = 0x200000

// realPath는 연 폴더의 지금 경로다.
func realPath(dir *os.File) (string, error) {
	return os.Readlink("/proc/self/fd/" + strconv.Itoa(int(dir.Fd())))
}

// Serve는 conn으로 disk.scan 요청 하나를 받아 처리한다(전체 스캔 서비스). 요청을 보낸 쪽은 도우미의 root worker다.
// 소켓은 root만 열 수 있지만 대상은 여기서 다시 검사한다.
func Serve(conn net.Conn, cfg Config) error {
	conn.SetReadDeadline(time.Now().Add(10 * time.Second))
	req, err := proto.ReadRequest(conn)
	conn.SetReadDeadline(time.Time{})
	if err != nil {
		return err
	}
	var p proto.DiskScanParams
	if req.V != proto.Version || req.Op != proto.OpRun || req.Action != proto.ActionDiskScan {
		err = proto.NewError(proto.CodeBadRequest)
	} else {
		err = proto.DecodeParams(req.Params, &p)
	}
	if err != nil {
		proto.WriteResponse(conn, proto.Fail(err))
		return err
	}
	return Disk(conn, conn, cfg, p)
}

// Disk는 디스크 전체나 그 안의 폴더 하나를 훑어 out에 응답한다. conn은 받는 쪽이 끊었는지 보는 연결이다.
func Disk(conn net.Conn, out io.Writer, cfg Config, p proto.DiskScanParams) error {
	cfg = cfg.withDefaults()
	return run(conn, out, cfg, func(mounts []Mount) (*os.File, []string, error) {
		bad := proto.NewError(proto.CodeBadRequest)
		if !clean(p.Disk) || p.Dir != "" && !clean(p.Dir) {
			return nil, nil, bad
		}
		m, ok := at(mounts, p.Disk)
		if !ok || m.Point != p.Disk && p.Disk != cfg.System {
			return nil, nil, proto.NewError(proto.CodeOutsideRoots)
		}
		if _, in := within(p.Disk, cfg.SrvDir); p.Disk != cfg.System && (!in || p.Disk == cfg.SrvDir) {
			return nil, nil, proto.NewError(proto.CodeOutsideRoots)
		}
		if Remote(m.Type) {
			return nil, nil, proto.NewError(proto.CodeScanUnsupported)
		}
		rel := ""
		if p.Dir != "" {
			if rel, ok = within(p.Dir, p.Disk); !ok {
				return nil, nil, proto.NewError(proto.CodeOutsideRoots)
			}
		}
		var extra []string
		if p.Disk == cfg.System {
			extra = homes(cfg)
			for _, h := range extra {
				if _, in := within(path.Join(p.Disk, rel), h); in {
					return nil, nil, proto.NewError(proto.CodeOutsideRoots)
				}
			}
		}
		dir, err := OpenDir(p.Disk, rel)
		if err != nil {
			return nil, nil, err
		}
		// 다른 디스크가 마운트된 폴더는 그 디스크로 훑는다.
		if real, err := realPath(dir); err != nil || real != path.Join(p.Disk, rel) {
			dir.Close()
			return nil, nil, proto.NewError(proto.CodeOutsideRoots)
		} else if in, _ := at(mounts, real); in.Point != m.Point && !sameDir(m, in) {
			dir.Close()
			return nil, nil, proto.NewError(proto.CodeOutsideRoots)
		}
		return dir, extra, nil
	})
}

// sameDir은 sub가 m 안의 폴더를 그 자리에 다시 마운트한 것인지다.
func sameDir(m, sub Mount) bool {
	rel, in := within(sub.Point, m.Point)
	return in && sub.Dev == m.Dev && sub.Root == path.Join(m.Root, rel)
}

// Folder는 이미 연 폴더를 지금 프로세스의 권한으로 훑어 out에 응답한다(fs.scan).
func Folder(conn net.Conn, out io.Writer, cfg Config, open func() (*os.File, error)) error {
	return run(conn, out, cfg.withDefaults(), func([]Mount) (*os.File, []string, error) {
		dir, err := open()
		return dir, nil, err
	})
}

func clean(p string) bool {
	return len(p) <= 4096 && strings.HasPrefix(p, "/") && !strings.ContainsRune(p, 0) && path.Clean(p) == p
}

// homes는 시스템 디스크에서 빼는 홈 폴더다: /home과 일반 사용자(uid 1000 이상)의 홈. 홈이 다른 디스크에 있으면 그
// 디스크에서 세므로 여기서 빼도 달라지지 않는다.
func homes(cfg Config) []string {
	out := []string{path.Join(cfg.System, "home")}
	f, err := os.Open(cfg.Passwd)
	if err != nil {
		return out
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		p := strings.Split(sc.Text(), ":")
		if len(p) < 7 {
			continue
		}
		uid, err := strconv.Atoi(p[2])
		if err != nil || uid < 1000 || uid == 65534 || !clean(p[5]) || p[5] == "/" {
			continue
		}
		// 계정 파일의 홈이 심볼릭 링크를 거치면 실제 자리를 빼야 한다.
		home := path.Join(cfg.System, p[5])
		if real, err := filepath.EvalSymlinks(home); err == nil && real != cfg.System {
			home = real
		}
		out = append(out, home)
	}
	return out
}

// run은 open이 연 폴더에서 ncdu를 실행한다. 시작하기 전의 실패는 오류 응답이고, 시작하면 첫 응답(Partial) 뒤에 스트림을
// 보낸다. 받는 쪽이 연결을 끊으면 ncdu를 끝낸다.
func run(conn net.Conn, out io.Writer, cfg Config, open func([]Mount) (*os.File, []string, error)) error {
	var pl plan
	var bin string
	dir, err := func() (*os.File, error) {
		mounts, err := cfg.mounts()
		if err != nil {
			return nil, err
		}
		if bin, err = cfg.Ncdu.Find(); err != nil {
			return nil, proto.NewError(proto.CodeToolMissing)
		}
		dir, extra, err := open(mounts)
		if err != nil {
			return nil, err
		}
		real, err := realPath(dir)
		if err != nil {
			dir.Close()
			return nil, err
		}
		var ok bool
		if pl, ok = planFor(real, mounts, extra); !ok {
			dir.Close()
			return nil, proto.NewError(proto.CodeOutsideRoots)
		}
		return dir, nil
	}()
	if err != nil {
		err = codeOf(err)
		proto.WriteResponse(out, proto.Fail(err))
		return err
	}
	defer dir.Close()

	if err := proto.WriteResponse(out, proto.Response{OK: true, Partial: true}); err != nil {
		return proto.NewError(proto.CodeCanceled)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	// 요청 뒤에는 아무것도 오지 않으므로, 읽기가 끝나면 받는 쪽이 끊은 것이다.
	go func() {
		var b [1]byte
		conn.Read(b[:])
		cancel()
	}()
	s := proto.NewStreamWriter(out)
	go func() {
		t := time.NewTicker(keepAliveEvery)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				if s.KeepAlive() != nil {
					cancel()
					return
				}
			}
		}
	}()
	err = execute(ctx, bin, pl.args, dir, s)
	if ctx.Err() != nil {
		return proto.NewError(proto.CodeCanceled)
	}
	cancel()
	if err != nil {
		e := proto.NewError(proto.CodeScanFailed)
		if s.End(proto.Fail(e)) != nil {
			return proto.NewError(proto.CodeCanceled)
		}
		return e
	}
	if s.End(proto.Response{OK: true}) != nil {
		return proto.NewError(proto.CodeCanceled)
	}
	return nil
}

// execute는 bin을 dir에서 실행하고 표준 출력을 out에 쓴다. 셸을 거치지 않고 환경 변수는 비운다.
//
// 우선순위와 부모가 죽으면 함께 끝나는 설정(Pdeathsig)은 스레드에 걸리므로, 스레드 하나를 차지해 실행하고 끝날 때까지
// 놓지 않는다. 고루틴이 끝나면 그 스레드는 버려진다(낮춘 우선순위를 다른 일에 쓰지 않게).
func execute(ctx context.Context, bin string, args []string, dir *os.File, out io.Writer) error {
	done := make(chan error, 1)
	go func() {
		runtime.LockOSThread()
		lowPriority()
		cmd := exec.CommandContext(ctx, bin, args...)
		cmd.Env = []string{}
		cmd.Dir = "/proc/self/fd/" + strconv.Itoa(int(dir.Fd()))
		cmd.Stdout = out
		cmd.WaitDelay = 2 * time.Second
		cmd.SysProcAttr = &syscall.SysProcAttr{Pdeathsig: syscall.SIGKILL}
		done <- cmd.Run()
	}()
	return <-done
}

// lowPriority는 지금 스레드의 CPU 우선순위를 낮추고 디스크 우선순위를 유휴 등급으로 둔다. 안 되면 그대로 실행한다.
func lowPriority() {
	syscall.Setpriority(syscall.PRIO_PROCESS, 0, niceness)
	const whoProcess, classIdle, classShift = 1, 3, 13
	syscall.Syscall(syscall.SYS_IOPRIO_SET, whoProcess, 0, classIdle<<classShift)
}

// codeOf는 여는 중의 오류를 도우미 오류 코드로 바꾼다.
func codeOf(err error) error {
	var pe *proto.Error
	if errors.As(err, &pe) {
		return pe
	}
	code := proto.CodeInternal
	switch {
	case errors.Is(err, syscall.ENOENT):
		code = proto.CodeNotFound
	case slices.ContainsFunc([]syscall.Errno{syscall.ENOTDIR, syscall.ELOOP}, func(e syscall.Errno) bool { return errors.Is(err, e) }):
		code = proto.CodeNotDir
	case errors.Is(err, syscall.EACCES), errors.Is(err, syscall.EPERM):
		code = proto.CodePermissionDenied
	}
	return proto.NewError(code)
}
