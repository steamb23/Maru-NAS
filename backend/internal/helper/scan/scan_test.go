package scan

import (
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"maru/backend/internal/helper/proto"
	"maru/backend/internal/helper/trustedbin"
)

const mountinfo = `25 1 8:1 / / rw,relatime shared:1 - ext4 /dev/sda1 rw
26 25 0:5 / /proc rw,nosuid shared:2 - proc proc rw
30 25 8:1 /root /root ro,relatime shared:1 - ext4 /dev/sda1 rw
31 25 8:1 /tmp/systemd-private-x/tmp /var/tmp rw,relatime shared:1 - ext4 /dev/sda1 rw
40 25 8:17 / /srv/disk\\040one rw,relatime - ext4 /dev/sdb1 rw
41 40 8:17 /media /srv/disk\\040one/export[1] rw,relatime - ext4 /dev/sdb1 rw
42 25 0:40 / /srv/pool rw,relatime - btrfs /dev/sdc1 rw
43 42 0:40 /vol /srv/pool/vol rw,relatime - btrfs /dev/sdc1 rw
44 42 8:49 / /srv/pool/other rw,relatime - xfs /dev/sdd1 rw
45 25 0:50 / /srv/mergerfs/all rw,relatime - fuse.mergerfs a:b rw
46 25 0:51 / /srv/remote rw,relatime - nfs4 host:/x rw
`

func fixture() []Mount {
	m, err := ParseMounts(strings.NewReader(strings.ReplaceAll(mountinfo, `\\`, `\`)))
	if err != nil {
		panic(err)
	}
	return m
}

func TestParseMounts(t *testing.T) {
	m := fixture()
	if len(m) != 11 || m[4] != (Mount{Dev: "8:17", Root: "/", Point: "/srv/disk one", Type: "ext4"}) {
		t.Fatalf("mounts = %+v", m)
	}
}

func TestPlan(t *testing.T) {
	base := []string{"--ignore-config", "-0", "-e", "-o", "-"}
	for _, c := range []struct {
		dir   string
		extra []string
		want  []string
	}{
		// 같은 자리에 다시 마운트한 /root는 빼지 않고, 다른 폴더를 올린 /var/tmp는 뺀다.
		{"/", []string{"/home"}, []string{"-x", "--exclude", "/home", "--exclude", "/proc", "--exclude", "/srv/disk one", "--exclude", `/srv/disk one/export\[1]`,
			"--exclude", "/srv/mergerfs/all", "--exclude", "/srv/pool", "--exclude", "/srv/pool/other", "--exclude", "/srv/pool/vol", "--exclude", "/srv/remote",
			"--exclude", "/var/tmp"}},
		{"/root/x", nil, []string{"-x"}},
		{"/srv/disk one", nil, []string{"-x", "--exclude", `/srv/disk one/export\[1]`}},
		{"/srv/disk one/docs", nil, []string{"-x"}},
		// btrfs의 하위 볼륨은 같은 파일 시스템이므로 남기고 다른 디스크만 뺀다.
		{"/srv/pool", nil, []string{"--exclude", ".snapshots", "--exclude", "/srv/pool/other"}},
		{"/srv/mergerfs/all", nil, []string{"-x"}},
	} {
		p, ok := planFor(c.dir, fixture(), c.extra)
		want := append(append(slices.Clone(base), c.want...), ".")
		if !ok || !slices.Equal(p.args, want) {
			t.Errorf("%s:\n got %q\nwant %q", c.dir, p.args, want)
		}
	}
}

func TestRemote(t *testing.T) {
	for typ, want := range map[string]bool{"ext4": false, "btrfs": false, "fuse.mergerfs": false, "nfs4": true, "cifs": true, "fuse.sshfs": true, "fuse": true} {
		if Remote(typ) != want {
			t.Errorf("Remote(%s) != %v", typ, want)
		}
	}
}

// env는 임시 폴더를 디스크로 쓰는 설정과 가짜 ncdu(셸 스크립트)다.
func env(t *testing.T, script string) (Config, string) {
	t.Helper()
	root := t.TempDir()
	if real, err := filepath.EvalSymlinks(root); err == nil {
		root = real
	}
	disk := filepath.Join(root, "srv", "disk")
	for _, d := range []string{filepath.Join(disk, "a", "b"), filepath.Join(root, "srv", "nfs"), filepath.Join(root, "sys", "home", "u"), filepath.Join(root, "sys", "etc")} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	bin := filepath.Join(root, "ncdu")
	if err := os.WriteFile(bin, []byte("#!/bin/sh\n"+script), 0o755); err != nil {
		t.Fatal(err)
	}
	info := fmt.Sprintf("1 0 8:1 / / rw,x - ext4 x rw\n2 1 8:2 / %s rw,x - ext4 x rw\n3 1 0:9 / %s/srv/nfs rw,x - nfs4 x rw\n4 1 8:3 / %s/sys rw,x - ext4 x rw\n", disk, root, root)
	return Config{Ncdu: trustedbin.Locator{Paths: []string{bin}, Dev: true}, SrvDir: filepath.Join(root, "srv"), System: filepath.Join(root, "sys"),
		Passwd:    filepath.Join(root, "none"),
		MountInfo: func() (io.ReadCloser, error) { return io.NopCloser(strings.NewReader(info)), nil }}, root
}

// ask는 Serve에 요청 하나를 보내고 첫 응답과 나머지 스트림을 돌려준다.
func ask(t *testing.T, cfg Config, p proto.DiskScanParams) (proto.Response, io.Reader, net.Conn, chan error) {
	t.Helper()
	a, b := net.Pipe()
	done := make(chan error, 1)
	go func() { defer b.Close(); done <- Serve(b, cfg) }()
	t.Cleanup(func() { a.Close() })
	raw := fmt.Sprintf(`{"disk":%q,"dir":%q}`, p.Disk, p.Dir)
	if err := proto.WriteRequest(a, proto.Request{V: proto.Version, Op: proto.OpRun, Action: proto.ActionDiskScan, Params: []byte(raw)}); err != nil {
		t.Fatal(err)
	}
	resp, err := proto.ReadResponse(a)
	if err != nil {
		t.Fatal(err)
	}
	return resp, proto.NewStreamReader(a), a, done
}

func TestServe(t *testing.T) {
	cfg, root := env(t, `pwd; echo "$@"; env | grep -v "^PWD=\\|^_=\\|^SHLVL=\\|^OLDPWD="; true`)
	resp, r, _, done := ask(t, cfg, proto.DiskScanParams{Disk: root + "/srv/disk", Dir: root + "/srv/disk/a"})
	if !resp.OK || !resp.Partial {
		t.Fatalf("resp = %+v", resp)
	}
	out, err := io.ReadAll(r)
	if err != nil {
		t.Fatal(err)
	}
	if want := root + "/srv/disk/a\n--ignore-config -0 -e -o - -x .\n"; string(out) != want {
		t.Errorf("out = %q, want %q", out, want)
	}
	if err := <-done; err != nil {
		t.Errorf("err = %v", err)
	}
}

func TestServeSystem(t *testing.T) {
	cfg, root := env(t, `echo "$@"`)
	_, r, _, _ := ask(t, cfg, proto.DiskScanParams{Disk: root + "/sys"})
	out, _ := io.ReadAll(r)
	if !strings.Contains(string(out), "--exclude "+root+"/sys/home .") {
		t.Errorf("홈을 빼지 않음: %q", out)
	}
}

func TestServeRefuses(t *testing.T) {
	cfg, root := env(t, "exit 0")
	os.Symlink("/etc", filepath.Join(root, "srv/disk/link"))
	os.Symlink("a", filepath.Join(root, "srv/disk/inner"))
	os.WriteFile(filepath.Join(root, "srv/disk/file"), nil, 0o644)
	for _, c := range []struct{ disk, dir, code string }{
		{"/etc", "", proto.CodeOutsideRoots},
		{"/", "", proto.CodeOutsideRoots},
		{"/srv", "", proto.CodeOutsideRoots},
		{"/srv/disk/a", "", proto.CodeOutsideRoots},
		{"/srv/nfs", "", proto.CodeScanUnsupported},
		{"/srv/disk", "/srv/nfs", proto.CodeOutsideRoots},
		{"/srv/disk", "/srv/disk/link", proto.CodeNotDir},
		{"/srv/disk", "/srv/disk/link/ssh", proto.CodeNotDir},
		{"/srv/disk", "/srv/disk/inner/b", proto.CodeNotDir},
		{"/srv/disk", "/srv/disk/file", proto.CodeNotDir},
		{"/srv/disk", "/srv/disk/none", proto.CodeNotFound},
		{"/srv/disk", "/srv/disk/../x", proto.CodeBadRequest},
		{"/sys", "/sys/home/u", proto.CodeOutsideRoots},
		{"", "", proto.CodeBadRequest},
	} {
		p := proto.DiskScanParams{Disk: root + c.disk, Dir: root + c.dir}
		if c.disk == "/" || c.disk == "" || c.disk == "/etc" {
			p.Disk = c.disk
		}
		if c.dir == "" {
			p.Dir = ""
		}
		resp, _, _, _ := ask(t, cfg, p)
		if resp.OK || resp.Code != c.code {
			t.Errorf("%+v: %+v, want %s", c, resp, c.code)
		}
	}
	cfg.Ncdu.Paths = []string{root + "/none"}
	if resp, _, _, _ := ask(t, cfg, proto.DiskScanParams{Disk: root + "/srv/disk"}); resp.Code != proto.CodeToolMissing {
		t.Errorf("ncdu 없음: %+v", resp)
	}
}

func TestServeFailureAndCancel(t *testing.T) {
	cfg, root := env(t, "echo partial; exit 1")
	_, r, _, _ := ask(t, cfg, proto.DiskScanParams{Disk: root + "/srv/disk"})
	out, err := io.ReadAll(r)
	if string(out) != "partial\n" || proto.CodeOf(err) != proto.CodeScanFailed {
		t.Errorf("out = %q err = %v", out, err)
	}

	cfg, root = env(t, "echo $$; exec sleep 60")
	_, r, conn, done := ask(t, cfg, proto.DiskScanParams{Disk: root + "/srv/disk"})
	var pid int
	if _, err := fmt.Fscan(r, &pid); err != nil {
		t.Fatal(err)
	}
	conn.Close()
	select {
	case err := <-done:
		if proto.CodeOf(err) != proto.CodeCanceled {
			t.Errorf("err = %v", err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("연결을 끊어도 끝나지 않음")
	}
	if _, err := os.Stat(fmt.Sprintf("/proc/%d", pid)); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("프로세스 %d가 남음: %v", pid, err)
	}
}
