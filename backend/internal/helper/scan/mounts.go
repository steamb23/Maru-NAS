// Package scan은 디스크 용량 분석의 스캔을 실행한다: 폴더를 심볼릭 링크를 따라가지 않고 열고, 뺄 곳을 마운트 목록으로
// 정하고, ncdu를 고정 인자로 실행해 그 출력을 흘려보낸다.
//
// 권한 도우미의 worker(fs.scan, 로그인한 사용자의 권한)와 전체 스캔 서비스(`maru-helper scan`, 읽기 전용)가 함께 쓴다.
// 부르는 쪽이 보낸 값은 훑을 폴더뿐이고 나머지는 여기서 정한다. 설계는 .claude/docs/disk-usage.md의 "스캔 실행".
// 표준 라이브러리만 쓴다.
package scan

import (
	"bufio"
	"io"
	"path"
	"slices"
	"strconv"
	"strings"
)

// Mount는 마운트 하나다(/proc/self/mountinfo).
type Mount struct {
	// Dev는 장치 번호(major:minor), Root는 그 파일 시스템 안에서 마운트한 폴더다.
	Dev  string
	Root string
	// Point는 마운트 지점, Type은 파일 시스템 종류다.
	Point string
	Type  string
}

// ParseMounts는 /proc/self/mountinfo 형식(proc(5))을 읽는다.
func ParseMounts(r io.Reader) ([]Mount, error) {
	var out []Mount
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 0, 64<<10), 1<<20)
	for sc.Scan() {
		f := strings.Fields(sc.Text())
		// 36 35 98:0 /root /point opts [선택 항목…] - type source super
		sep := slices.Index(f, "-")
		if sep < 6 || len(f) < sep+2 {
			continue
		}
		out = append(out, Mount{Dev: f[2], Root: unescape(f[3]), Point: unescape(f[4]), Type: f[sep+1]})
	}
	return out, sc.Err()
}

// unescape는 \040 같은 8진 이스케이프를 푼다.
func unescape(s string) string {
	if !strings.Contains(s, `\`) {
		return s
	}
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] == '\\' && i+3 < len(s) {
			if n, err := strconv.ParseUint(s[i+1:i+4], 8, 8); err == nil {
				b.WriteByte(byte(n))
				i += 3
				continue
			}
		}
		b.WriteByte(s[i])
	}
	return b.String()
}

// within은 p가 dir이거나 그 아래인지와, dir 기준 상대 경로다.
func within(p, dir string) (string, bool) {
	if p == dir {
		return "", true
	}
	if dir == "/" {
		return strings.TrimPrefix(p, "/"), strings.HasPrefix(p, "/")
	}
	return strings.CutPrefix(p, dir+"/")
}

// at은 p가 든 마운트다. 같은 곳에 여러 번 마운트했으면 마지막 것이 보인다.
func at(mounts []Mount, p string) (Mount, bool) {
	var best Mount
	ok := false
	for _, m := range mounts {
		if _, in := within(p, m.Point); in && (!ok || len(m.Point) >= len(best.Point)) {
			best, ok = m, true
		}
	}
	return best, ok
}

// Remote는 전체 스캔에서 빼는 파일 시스템인지다. 원격은 읽기 권한이 통하지 않고 원격 서버에 부담을 준다. mergerfs는
// 로컬 디스크를 묶은 것이라 뺄 이유가 없다.
func Remote(fstype string) bool {
	switch fstype {
	case "fuse.mergerfs", "fuseblk":
		return false
	case "nfs", "nfs4", "cifs", "smb3", "smbfs", "ceph", "9p", "afs", "ncpfs", "autofs":
		return true
	}
	return fstype == "fuse" || strings.HasPrefix(fstype, "fuse.")
}

// plan은 폴더 하나를 훑는 ncdu 인자다.
type plan struct {
	mount Mount
	args  []string
}

// planFor는 실제 경로 real을 훑을 때의 인자를 정한다. extra는 더 뺄 절대 경로다(시스템 디스크의 홈).
//
// 하위 마운트는 모두 뺀다. -x만으로는 같은 디스크의 bind 마운트를 두 번 센다. 다만 같은 폴더를 그 자리에 다시 마운트한
// 것은 빼지 않는다. systemd 유닛의 하드닝(ProtectHome=read-only 등)이 /root나 /home을 그렇게 다시 마운트하므로,
// 빼면 유닛 안에서만 그 폴더가 사라진다. btrfs는 공유 폴더가 하위 볼륨이라 -x를 쓰면 통째로 빠진다.
func planFor(real string, mounts []Mount, extra []string) (plan, bool) {
	m, ok := at(mounts, real)
	if !ok {
		return plan{}, false
	}
	args := []string{"--ignore-config", "-0", "-e", "-o", "-"}
	if m.Type == "btrfs" {
		args = append(args, "--exclude", ".snapshots")
	} else {
		args = append(args, "-x")
	}
	skip := slices.Clone(extra)
	for i, sub := range mounts {
		rel, in := within(sub.Point, m.Point)
		if !in || rel == "" {
			continue
		}
		// 뒤에 같은 곳을 다시 마운트했으면 그쪽만 본다.
		if slices.ContainsFunc(mounts[i+1:], func(o Mount) bool { return o.Point == sub.Point }) {
			continue
		}
		if sub.Dev == m.Dev && sub.Root == path.Join(m.Root, rel) {
			continue
		}
		skip = append(skip, sub.Point)
	}
	slices.Sort(skip)
	for _, p := range slices.Compact(skip) {
		if rel, in := within(p, real); in && rel != "" {
			args = append(args, "--exclude", escape(p))
		}
	}
	return plan{mount: m, args: append(args, ".")}, true
}

// escape는 fnmatch(3) 패턴의 글자를 이스케이프한다.
func escape(p string) string {
	return strings.NewReplacer(`\`, `\\`, `*`, `\*`, `?`, `\?`, `[`, `\[`).Replace(p)
}
