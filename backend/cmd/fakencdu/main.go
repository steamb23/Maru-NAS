// fakencdu는 개발 서버(make dev-fake)의 가짜 ncdu다. 가짜 디스크의 폴더를 실제로 걸으며 ncdu의 내보내기 형식을 내되,
// 파일의 겉보기 크기를 차지하는 크기로 보고한다. 개발용 파일은 희소 파일이라 실제 ncdu로는 모두 0에 가깝게 나온다.
//
// 도우미가 빈 환경 변수로 실행하므로 설정은 실행 파일 옆의 fakencdu.json에서 읽는다(시나리오는 FAKENCDU_SCENARIO로
// scripts/dev.sh가 정한다). 소유자는 설정의 owners(경로 조각 → uid)로 흉내 낸다.
package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

type config struct {
	// DelayMs는 폴더 하나마다 쉬는 시간이다(진행 화면 확인).
	DelayMs int `json:"delayMs"`
	// Fail이면 중간에 실패로 끝난다.
	Fail bool `json:"fail"`
	// Owners는 경로에 든 조각마다 보고할 uid다. 가장 긴 조각을 쓴다.
	Owners map[string]uint32 `json:"owners"`
}

type item struct {
	Name      string `json:"name"`
	ASize     int64  `json:"asize,omitempty"`
	DSize     int64  `json:"dsize,omitempty"`
	Dev       uint64 `json:"dev,omitempty"`
	Ino       uint64 `json:"ino"`
	HLink     bool   `json:"hlnkc,omitempty"`
	NLink     uint64 `json:"nlink,omitempty"`
	UID       uint32 `json:"uid"`
	GID       uint32 `json:"gid"`
	Mode      uint32 `json:"mode"`
	MTime     int64  `json:"mtime"`
	ReadError bool   `json:"read_error,omitempty"`
	Excluded  string `json:"excluded,omitempty"`
}

func main() {
	if len(os.Args) > 1 && os.Args[1] == "--version" {
		fmt.Println("ncdu 1.22")
		return
	}
	var cfg config
	if exe, err := os.Executable(); err == nil {
		if b, err := os.ReadFile(filepath.Join(filepath.Dir(exe), "fakencdu.json")); err == nil {
			json.Unmarshal(b, &cfg)
		}
	}
	var exclude []string
	for i, a := range os.Args {
		if a == "--exclude" && i+1 < len(os.Args) {
			exclude = append(exclude, strings.NewReplacer(`\\`, `\`, `\*`, `*`, `\?`, `?`, `\[`, `[`).Replace(os.Args[i+1]))
		}
	}
	// 작업 폴더는 /proc/self/fd/N으로 열려 있으므로 실제 경로를 다시 읽는다.
	root, err := os.Readlink("/proc/self/cwd")
	if err != nil {
		os.Exit(1)
	}
	w := bufio.NewWriterSize(os.Stdout, 64<<10)
	fmt.Fprintf(w, `[1,2,{"progname":"ncdu","progver":"1.22","timestamp":%d}`, time.Now().Unix())
	n := 0
	var walk func(p, name string)
	entry := func(p, name string) (item, os.FileInfo, bool) {
		st, err := os.Lstat(p)
		if err != nil {
			return item{}, nil, false
		}
		sys := st.Sys().(*syscall.Stat_t)
		it := item{Name: name, ASize: st.Size(), DSize: (st.Size() + 4095) / 4096 * 4096, Ino: sys.Ino, UID: sys.Uid, GID: sys.Gid, Mode: sys.Mode, MTime: st.ModTime().Unix()}
		best := 0
		for part, uid := range cfg.Owners {
			if len(part) > best && strings.Contains(p+"/", part) {
				best, it.UID = len(part), uid
			}
		}
		if st.Mode().IsRegular() && sys.Nlink > 1 {
			it.HLink, it.NLink = true, uint64(sys.Nlink)
		}
		return it, st, true
	}
	put := func(v item) {
		b, _ := json.Marshal(v)
		w.Write(b)
	}
	walk = func(p, name string) {
		it, _, ok := entry(p, name)
		if !ok {
			return
		}
		if name == root {
			var st syscall.Stat_t
			if syscall.Lstat(p, &st) == nil {
				it.Dev = uint64(st.Dev)
			}
		}
		list, err := os.ReadDir(p)
		it.ReadError = err != nil
		w.WriteString(",\n[")
		put(it)
		if cfg.DelayMs > 0 {
			w.Flush()
			time.Sleep(time.Duration(cfg.DelayMs) * time.Millisecond)
		}
		if n++; cfg.Fail && n > 8 {
			w.Flush()
			os.Exit(1)
		}
		for _, e := range list {
			q := filepath.Join(p, e.Name())
			skip := false
			for _, x := range exclude {
				skip = skip || q == x || e.Name() == x
			}
			if skip {
				w.WriteString(",\n")
				put(item{Name: e.Name(), Excluded: "pattern"})
				continue
			}
			if e.IsDir() {
				walk(q, e.Name())
				continue
			}
			if v, _, ok := entry(q, e.Name()); ok {
				w.WriteString(",\n")
				put(v)
			}
		}
		w.WriteString("]")
	}
	walk(root, root)
	w.WriteString("]\n")
	w.Flush()
}
