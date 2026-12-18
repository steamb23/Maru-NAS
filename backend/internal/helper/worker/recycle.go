package worker

import (
	"errors"
	"io/fs"
	"os"
	"path"
	"regexp"
	"slices"
	"strings"
	"syscall"
	"unicode/utf8"

	"maru/backend/internal/helper/proto"
)

// SMB 휴지통: OMV가 SMB 공유에 "휴지통"을 켜면 Samba vfs_recycle이 SMB로 지운 파일을 공유 폴더 안의
// .recycle/%U(사용자 이름)로 옮긴다. OMV의 기본값은 keeptree(원래 폴더 구조를 그대로 둔다), versions(같은 이름이
// 있으면 "Copy #N of <이름>"), touch(옮길 때 접근 시각을 지운 시각으로 바꾼다)다. trashinfo가 없으므로
//   - 항목은 휴지통 안의 폴더가 아닌 것(파일, 링크 등)이고, 이름은 휴지통 기준 상대 경로다(Samba는 폴더를 옮기지
//     않고 파일만 옮기며 폴더 구조는 만들어 둔다)
//   - 원래 경로는 공유 폴더 + 상대 경로("Copy #N of " 접두사는 뗀다), 지운 시각은 접근 시각이다
//   - %U는 SMB 세션 이름이라 계정 이름과 대소문자가 다를 수 있으므로 이름이 아니라 소유자(uid)로 사용자 폴더를 찾는다
//
// 공유 폴더는 마운트 지점이 아니라 worker가 찾을 수 없으므로 maru가 보이는 폴더를 보낸다(RecycleParams). 모든
// 연산은 사용자 권한으로 기준 디렉터리의 os.Root 안에서 하며, 넣기는 하지 않는다(파일 탐색기의 삭제는 FreeDesktop
// 휴지통으로 간다).

const recycleDirName = ".recycle"

// MaxRecycleVisit는 SMB 휴지통을 훑을 때 읽는 디렉터리 항목 수의 상한이다(넘치면 목록은 Truncated, 개수는 거기까지).
var MaxRecycleVisit = 200000

// recycleCopyPrefix는 vfs_recycle versions가 붙이는 이름 앞부분이다.
var recycleCopyPrefix = regexp.MustCompile(`^Copy #[0-9]+ of `)

// recycleOrigName은 휴지통 안의 이름에서 원래 이름을 되찾는다. 접두사만 있으면 그대로 둔다.
func recycleOrigName(name string) string {
	if orig := recycleCopyPrefix.ReplaceAllString(name, ""); orig != "" {
		return orig
	}
	return name
}

// recycleBinsIn은 기준 디렉터리 안의 폴더 root(절대 경로)에 있는 사용자의 SMB 휴지통이다: root/.recycle 아래
// 심볼릭 링크가 아니고 사용자 소유인 폴더. .recycle 자신도 심볼릭 링크가 아니어야 한다.
func recycleBinsIn(r *os.Root, base, root string, uid int) []trashDir {
	repo := path.Join(relIn(base, root), recycleDirName)
	fi, err := r.Lstat(repo)
	if err != nil || !fi.IsDir() || fi.Mode()&fs.ModeSymlink != 0 {
		return nil
	}
	f, err := r.Open(repo)
	if err != nil {
		return nil
	}
	ents, _ := f.ReadDir(-1)
	f.Close()
	var out []trashDir
	for _, e := range ents {
		if !e.IsDir() {
			continue
		}
		rel := path.Join(repo, e.Name())
		if fi, err := r.Lstat(rel); err == nil && ownedDir(fi, uid) {
			out = append(out, trashDir{base: base, rel: rel, top: root, kind: proto.TrashSMB})
		}
	}
	return out
}

// recycleBins는 roots(maru가 보낸 공유 폴더와 홈) 안의 사용자의 SMB 휴지통이다. 기준 밖이거나 잘못된 경로는 건너뛴다.
func recycleBins(job Job, cfg Config, roots []string) ([]trashDir, error) {
	if len(roots) == 0 {
		return nil, nil
	}
	if len(roots) > proto.MaxRecycleRoots {
		return nil, proto.NewError(proto.CodeBadRequest)
	}
	bs, err := bases(job, cfg)
	if err != nil {
		return nil, err
	}
	uid := os.Getuid()
	var out []trashDir
	seen := map[string]bool{}
	for _, root := range roots {
		t, err := resolve(root, bs)
		if err != nil || seen[t.path] {
			continue
		}
		seen[t.path] = true
		r, err := os.OpenRoot(t.base)
		if err != nil {
			continue
		}
		out = append(out, recycleBinsIn(r, t.base, t.path, uid)...)
		r.Close()
	}
	return out, nil
}

// findRecycleBin은 abs가 사용자의 SMB 휴지통(<폴더>/.recycle/<사용자 소유 폴더>)인지 확인한다.
func findRecycleBin(job Job, cfg Config, abs string) (trashDir, bool) {
	parent := path.Dir(abs)
	if path.Base(parent) != recycleDirName {
		return trashDir{}, false
	}
	bins, err := recycleBins(job, cfg, []string{path.Dir(parent)})
	if err != nil {
		return trashDir{}, false
	}
	for _, d := range bins {
		if d.abs() == abs {
			return d, true
		}
	}
	return trashDir{}, false
}

// findAnyTrashDir는 FreeDesktop 휴지통이나 SMB 휴지통 가운데 abs인 것이다.
func findAnyTrashDir(job Job, cfg Config, abs string) (trashDir, error) {
	d, err := findTrashDir(job, cfg, abs)
	if err == nil || proto.CodeOf(err) != proto.CodeNotFound {
		return d, err
	}
	if d, ok := findRecycleBin(job, cfg, abs); ok {
		return d, nil
	}
	return trashDir{}, proto.NewError(proto.CodeNotFound)
}

// walkRecycle은 휴지통 d 안의 폴더가 아닌 항목마다 fn(휴지통 기준 상대 경로, 정보)을 부른다. 심볼릭 링크는
// 따라가지 않는다. fn이 false를 돌려주거나 읽은 항목이 *visited가 MaxRecycleVisit를 넘으면 멈추고 false다.
// info가 false면 항목마다 Lstat하지 않고 fi로 nil을 넘긴다(개수만 셀 때, 디렉터리 항목의 종류만 본다).
func walkRecycle(r *os.Root, d trashDir, visited *int, info bool, fn func(name string, fi fs.FileInfo) bool) bool {
	var walk func(dir string) bool
	walk = func(dir string) bool {
		f, err := r.Open(path.Join(d.rel, dir))
		if err != nil {
			return true
		}
		ents, _ := f.ReadDir(-1)
		f.Close()
		for _, e := range ents {
			*visited++
			if *visited > MaxRecycleVisit {
				return false
			}
			name := e.Name()
			if dir != "." {
				name = dir + "/" + name
			}
			if e.IsDir() {
				if !walk(name) {
					return false
				}
				continue
			}
			var fi fs.FileInfo
			if info {
				var err error
				if fi, err = r.Lstat(path.Join(d.rel, name)); err != nil {
					continue
				}
			}
			if !fn(name, fi) {
				return false
			}
		}
		return true
	}
	return walk(".")
}

// recycleCount는 SMB 휴지통 항목 수다(사이드바의 개수). 파일 정보는 읽지 않고 상한에서 멈춘다. OMV의 기간이 0이면
// 휴지통이 끝없이 커질 수 있으므로 디렉터리 항목을 MaxRecycleVisit까지만 읽는다.
func recycleCount(bins []trashDir) int {
	n, visited := 0, 0
	for _, d := range bins {
		r, err := os.OpenRoot(d.base)
		if err != nil {
			continue
		}
		ok := walkRecycle(r, d, &visited, false, func(string, fs.FileInfo) bool { n++; return n < MaxTrashItems })
		r.Close()
		if !ok {
			break
		}
	}
	return n
}

// recycleList는 SMB 휴지통 항목을 res에 더한다. *size는 결과 크기의 어림값이다.
func recycleList(bins []trashDir, res *proto.TrashListResult, size *int) {
	visited := 0
	for _, d := range bins {
		r, err := os.OpenRoot(d.base)
		if err != nil {
			continue
		}
		trash := d.abs()
		ok := walkRecycle(r, d, &visited, true, func(name string, fi fs.FileInfo) bool {
			if len(res.Items) >= MaxTrashItems || *size >= maxTrashListBytes {
				return false
			}
			orig := path.Join(d.top, path.Dir(name), recycleOrigName(path.Base(name)))
			en := entryOf(path.Base(name), fi)
			it := proto.TrashItem{Trash: trash, Name: name, Path: orig, Type: en.Type, Size: en.Size, ModTime: en.ModTime, SMB: true}
			if st, ok := fi.Sys().(*syscall.Stat_t); ok {
				it.DeletedAt = st.Atim.Sec
			}
			if !utf8.ValidString(name) || !utf8.ValidString(orig) || !utf8.ValidString(trash) {
				it.BadName = true
				it.Name, it.Path, it.Trash = strings.ToValidUTF8(name, "�"), strings.ToValidUTF8(orig, "�"),
					strings.ToValidUTF8(trash, "�")
			}
			*size += len(it.Trash) + len(it.Name) + len(it.Path) + 120
			res.Items = append(res.Items, it)
			return true
		})
		r.Close()
		if !ok {
			res.Truncated = true
			return
		}
	}
}

// pruneRecycleDirs는 휴지통 안의 항목 name을 옮기거나 지운 뒤 비게 된 상위 폴더를 휴지통 폴더 바로 아래까지 지운다
// (OMV의 휴지통 정리 cron도 빈 폴더를 지운다). 비어 있지 않거나 지우지 못하면 멈춘다.
func pruneRecycleDirs(r *os.Root, d trashDir, name string) {
	for dir := path.Dir(name); dir != "." && dir != "/"; dir = path.Dir(dir) {
		if r.Remove(path.Join(d.rel, dir)) != nil {
			return
		}
	}
}

// recycleItem은 휴지통 d 안의 항목 name(상대 경로)이 있는지 확인하고 os.Root 안 경로를 돌려준다. 폴더는 항목이
// 아니다(목록에 없으므로 받지 않는다).
func recycleItem(r *os.Root, d trashDir, name string) (string, error) {
	if !proto.ValidRelName(name) {
		return "", proto.NewError(proto.CodeBadRequest)
	}
	src := path.Join(d.rel, name)
	fi, err := r.Lstat(src)
	if err != nil {
		return "", err
	}
	if fi.IsDir() {
		return "", proto.NewError(proto.CodeBadRequest)
	}
	return src, nil
}

// recycleEmpty는 SMB 휴지통의 내용을 모두 지운다. 휴지통 폴더 자신은 둔다(Samba가 다시 쓴다).
func recycleEmpty(bins []trashDir) error {
	for _, d := range bins {
		r, err := os.OpenRoot(d.base)
		if err != nil {
			return err
		}
		f, err := r.Open(d.rel)
		if errors.Is(err, fs.ErrNotExist) {
			r.Close()
			continue
		}
		if err != nil {
			r.Close()
			return err
		}
		names, _ := f.Readdirnames(-1)
		f.Close()
		slices.Sort(names)
		for _, n := range names {
			if err := r.RemoveAll(path.Join(d.rel, n)); err != nil {
				r.Close()
				return err
			}
		}
		r.Close()
	}
	return nil
}

// recycleParams는 fs.trashdirs·fs.trashlist·fs.trashempty의 인자다(인자가 없으면 SMB 휴지통을 보지 않는다).
func recycleParams(job Job) (proto.RecycleParams, error) {
	var p proto.RecycleParams
	if string(job.Params) == "null" {
		return p, nil
	}
	err := proto.DecodeParams(job.Params, &p)
	return p, err
}
