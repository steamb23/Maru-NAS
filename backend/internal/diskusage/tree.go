// Package diskusage는 디스크 용량 분석(disk-usage 애드온)의 서버 쪽이다: ncdu 출력 읽기와 집계, 결과 저장,
// 두 결과의 비교, 진행 중인 스캔 관리.
//
// 디스크를 훑는 것은 권한 도우미가 실행하는 ncdu다. 이 패키지는 그 출력을 흘려 읽으며 집계만 남긴다. 설계는
// .claude/docs/disk-usage.md에 있다. 경로는 로그에 남기지 않는다.
package diskusage

import (
	"cmp"
	"path"
	"slices"
	"strings"
	"sync"
)

const (
	// MinFile은 이름을 남기는 파일의 최소 크기다. 이보다 작은 파일은 폴더마다의 합계(Cell)로만 남긴다.
	MinFile = 1 << 20
	// MaxDirs와 MaxFiles는 결과 하나에 남기는 폴더와 파일의 최대 수다. 넘으면 작은 것부터 상위 폴더의 합계에 묶는다.
	MaxDirs  = 500_000
	MaxFiles = 300_000
)

// 폴더의 상태(Dir.Flags)
const (
	// DirUnreadable은 읽지 못했거나 안의 일부를 읽지 못한 폴더다.
	DirUnreadable = 1 << iota
	// DirBadName은 이름이 UTF-8이 아니거나 바뀐 글자(U+FFFD)가 든 폴더다. 보이기만 하고 경로로 쓰지 않는다.
	DirBadName
	// DirDomain은 다른 장치(btrfs 하위 볼륨 등)가 시작하는 폴더다. 하드 링크의 inode 번호는 이 폴더 아래에서만 같은 뜻이다.
	DirDomain
	// DirSkipped는 세지 않은 폴더다(다른 디스크가 마운트된 곳, 다른 사용자의 홈 등 뺀 곳).
	DirSkipped
)

// Dir은 폴더 하나다. 트리의 폴더는 깊이 우선 순서로 놓이므로 Parent는 언제나 자기 번호보다 작다.
type Dir struct {
	Parent int32
	UID    uint32
	Flags  uint8
	Name   string
	// Own은 폴더 자신(디렉터리 항목)이 차지하는 크기, Size는 안의 모든 것을 더한 크기다.
	Own, Size int64
	// Files와 Dirs는 안에 든 파일과 폴더 수다(하위 폴더 포함).
	Files, Dirs int64
	// Folded는 이름을 남기지 않고 이 폴더의 합계에 묶은 작은 하위 폴더 수다.
	Folded int64
	MTime  int64
}

// File은 MinFile 이상인 파일이다.
type File struct {
	Dir   int32
	UID   uint32
	Name  string
	Size  int64
	MTime int64
	// BadName은 이름이 UTF-8이 아니라 경로로 쓸 수 없다는 뜻이다.
	BadName bool
}

// Cell은 폴더 바로 안의 작은 파일을 확장자·기간·소유자로 나눈 합계다.
type Cell struct {
	Dir  int32
	Ext  int32
	UID  uint32
	Age  uint8
	N    int64
	Size int64
}

// Link는 하드 링크가 둘 이상인 파일이다. 크기는 Dir에서 한 번만 셌다. Domain은 inode 번호가 속한 장치의 맨 위 폴더다.
type Link struct {
	Domain int32
	Dir    int32
	Ino    uint64
}

// Tree는 스캔 하나의 집계다. 만든 뒤에는 바꾸지 않는다(고치는 함수는 새 Tree를 돌려준다). 여러 고루틴이 함께 읽는다.
type Tree struct {
	Dirs  []Dir
	Files []File
	Cells []Cell
	Links []Link
	// Exts는 Cell.Ext가 가리키는 확장자다(점 포함 소문자, 없으면 빈 문자열). 0번은 언제나 빈 문자열이다.
	Exts []string
	// At은 파일을 기간으로 나눌 때 기준으로 삼는 스캔 시각(Unix 초)이다.
	At int64

	once sync.Once
	idx  *index
}

// index는 조회에 쓰는 순서다. 처음 조회할 때 만든다.
type index struct {
	// dirKids[dirAt[i]:dirAt[i+1]]은 폴더 i 바로 안의 폴더(큰 것부터), fileKids와 fileAt은 파일이다.
	dirAt, dirKids   []int32
	fileAt, fileKids []int32
	cellAt, cellKids []int32
	// filesBySize는 모든 파일 번호를 큰 것부터 놓은 것이다.
	filesBySize []int32
}

func group(n, m int, parent func(int) int32) (at, kids []int32) {
	at = make([]int32, n+1)
	for i := range m {
		if p := parent(i); p >= 0 {
			at[p+1]++
		}
	}
	for i := range n {
		at[i+1] += at[i]
	}
	kids = make([]int32, at[n])
	next := slices.Clone(at)
	for i := range m {
		if p := parent(i); p >= 0 {
			kids[next[p]] = int32(i)
			next[p]++
		}
	}
	return at, kids
}

func (t *Tree) index() *index {
	t.once.Do(func() {
		x := &index{}
		n := len(t.Dirs)
		x.dirAt, x.dirKids = group(n, n, func(i int) int32 { return t.Dirs[i].Parent })
		x.fileAt, x.fileKids = group(n, len(t.Files), func(i int) int32 { return t.Files[i].Dir })
		x.cellAt, x.cellKids = group(n, len(t.Cells), func(i int) int32 { return t.Cells[i].Dir })
		bySize := func(a, b int32) int {
			return cmp.Or(cmp.Compare(t.Files[b].Size, t.Files[a].Size), strings.Compare(t.Files[a].Name, t.Files[b].Name), cmp.Compare(a, b))
		}
		for i := range n {
			slices.SortFunc(x.dirKids[x.dirAt[i]:x.dirAt[i+1]], func(a, b int32) int {
				return cmp.Or(cmp.Compare(t.Dirs[b].Size, t.Dirs[a].Size), strings.Compare(t.Dirs[a].Name, t.Dirs[b].Name), cmp.Compare(a, b))
			})
			slices.SortFunc(x.fileKids[x.fileAt[i]:x.fileAt[i+1]], bySize)
		}
		x.filesBySize = make([]int32, len(t.Files))
		for i := range x.filesBySize {
			x.filesBySize[i] = int32(i)
		}
		slices.SortFunc(x.filesBySize, bySize)
		t.idx = x
	})
	return t.idx
}

func (t *Tree) subdirs(d int32) []int32 {
	x := t.index()
	return x.dirKids[x.dirAt[d]:x.dirAt[d+1]]
}

func (t *Tree) filesIn(d int32) []int32 {
	x := t.index()
	return x.fileKids[x.fileAt[d]:x.fileAt[d+1]]
}

func (t *Tree) cellsIn(d int32) []int32 {
	x := t.index()
	return x.cellKids[x.cellAt[d]:x.cellAt[d+1]]
}

// small은 폴더 d 바로 안에 있는, 이름을 남기지 않은 파일의 수와 크기다.
func (t *Tree) small(d int32) (n, size int64) {
	for _, c := range t.cellsIn(d) {
		n += t.Cells[c].N
		size += t.Cells[c].Size
	}
	return n, size
}

// Find는 맨 위 폴더 기준 상대 경로(빈 문자열이면 맨 위)의 폴더 번호다. 이름이 깨진 폴더는 찾지 않는다.
func (t *Tree) Find(rel string) (int32, bool) {
	if len(t.Dirs) == 0 {
		return 0, false
	}
	var cur int32
	if rel == "" {
		return 0, true
	}
	for name := range strings.SplitSeq(rel, "/") {
		next := int32(-1)
		for _, k := range t.subdirs(cur) {
			if d := &t.Dirs[k]; d.Name == name && d.Flags&DirBadName == 0 {
				next = k
				break
			}
		}
		if next < 0 {
			return 0, false
		}
		cur = next
	}
	return cur, true
}

// FindFile은 상대 경로의 파일(MinFile 이상) 번호다.
func (t *Tree) FindFile(rel string) (int32, bool) {
	dir, name := path.Split(rel)
	d, ok := t.Find(strings.TrimSuffix(dir, "/"))
	if !ok || name == "" {
		return 0, false
	}
	for _, f := range t.filesIn(d) {
		if t.Files[f].Name == name && !t.Files[f].BadName {
			return f, true
		}
	}
	return 0, false
}

// Path는 폴더 d의 상대 경로다. 맨 위면 빈 문자열이다. usable은 경로의 이름이 모두 온전해 파일 연산에 쓸 수 있는지다.
func (t *Tree) Path(d int32) (rel string, usable bool) {
	usable = true
	var parts []string
	for ; d > 0; d = t.Dirs[d].Parent {
		parts = append(parts, t.Dirs[d].Name)
		usable = usable && t.Dirs[d].Flags&DirBadName == 0
	}
	slices.Reverse(parts)
	return strings.Join(parts, "/"), usable
}

// domain은 폴더 d가 속한 장치의 맨 위 폴더다.
func (t *Tree) domain(d int32) int32 {
	for d > 0 && t.Dirs[d].Flags&DirDomain == 0 {
		d = t.Dirs[d].Parent
	}
	return d
}

// within은 폴더마다 top 자신이거나 그 아래인지다.
func (t *Tree) within(top int32) []bool {
	in := make([]bool, len(t.Dirs))
	in[top] = true
	for i := int(top) + 1; i < len(t.Dirs); i++ {
		// 깊이 우선 순서라 부모를 먼저 정했다.
		in[i] = in[t.Dirs[i].Parent]
	}
	return in
}

// sum은 폴더의 합계(Size, Files, Dirs)를 처음부터 다시 계산한다.
func (t *Tree) sum() {
	for i := range t.Dirs {
		d := &t.Dirs[i]
		d.Size, d.Files, d.Dirs = d.Own, 0, d.Folded
	}
	for i := range t.Files {
		d := &t.Dirs[t.Files[i].Dir]
		d.Size += t.Files[i].Size
		d.Files++
	}
	for i := range t.Cells {
		d := &t.Dirs[t.Cells[i].Dir]
		d.Size += t.Cells[i].Size
		d.Files += t.Cells[i].N
	}
	for i := len(t.Dirs) - 1; i > 0; i-- {
		d, p := &t.Dirs[i], &t.Dirs[t.Dirs[i].Parent]
		p.Size += d.Size
		p.Files += d.Files
		p.Dirs += d.Dirs + 1
	}
}

// Unreadable은 읽지 못한 폴더 수다.
func (t *Tree) Unreadable() int {
	n := 0
	for i := range t.Dirs {
		if t.Dirs[i].Flags&DirUnreadable != 0 {
			n++
		}
	}
	return n
}

// Without은 상대 경로 rels의 항목(폴더는 그 아래까지)을 뺀 새 Tree와, 뺀 크기의 합이다. 없는 경로는 건너뛴다. 맨 위
// 폴더는 빼지 않는다. 뺀 것이 없으면 t를 그대로 돌려준다.
func (t *Tree) Without(rels []string) (*Tree, int64) {
	dropDir := map[int32]bool{}
	dropFile := map[int32]bool{}
	for _, rel := range rels {
		if rel == "" {
			continue
		}
		if d, ok := t.Find(rel); ok {
			dropDir[d] = true
		} else if f, ok := t.FindFile(rel); ok {
			dropFile[f] = true
		}
	}
	if len(dropDir)+len(dropFile) == 0 {
		return t, 0
	}
	out := &Tree{Exts: t.Exts, At: t.At}
	remap := make([]int32, len(t.Dirs))
	for i := range t.Dirs {
		d := t.Dirs[i]
		if dropDir[int32(i)] || (i > 0 && remap[d.Parent] < 0) {
			remap[i] = -1
			continue
		}
		if i > 0 {
			d.Parent = remap[d.Parent]
		}
		remap[i] = int32(len(out.Dirs))
		out.Dirs = append(out.Dirs, d)
	}
	for i, f := range t.Files {
		if f.Dir = remap[f.Dir]; f.Dir >= 0 && !dropFile[int32(i)] {
			out.Files = append(out.Files, f)
		}
	}
	for _, c := range t.Cells {
		if c.Dir = remap[c.Dir]; c.Dir >= 0 {
			out.Cells = append(out.Cells, c)
		}
	}
	for _, l := range t.Links {
		l.Dir, l.Domain = remap[l.Dir], remap[l.Domain]
		if l.Dir >= 0 && l.Domain >= 0 {
			out.Links = append(out.Links, l)
		}
	}
	out.sum()
	return out, t.Dirs[0].Size - out.Dirs[0].Size
}

// Replace는 폴더 at(맨 위가 아님)을 sub로 바꾼 새 Tree다. sub는 그 폴더 하나를 SeenOutside로 다시 스캔한 결과다.
// 폴더 이름은 원래 것을 쓴다. 폴더·파일 수 상한은 다시 적용한다.
func (t *Tree) Replace(at int32, sub *Tree) *Tree {
	in := t.within(at)
	out := &Tree{Exts: slices.Clone(t.Exts), At: t.At}
	ext := out.extIDs()
	extMap := make([]int32, len(sub.Exts))
	for i, e := range sub.Exts {
		j, ok := ext[e]
		if !ok {
			j = int32(len(out.Exts))
			out.Exts = append(out.Exts, e)
			ext[e] = j
		}
		extMap[i] = j
	}
	remap := make([]int32, len(t.Dirs))
	var base int32
	for i := range t.Dirs {
		if int32(i) == at {
			base = int32(len(out.Dirs))
			for j, d := range sub.Dirs {
				if j == 0 {
					d.Name, d.Parent = t.Dirs[at].Name, remap[t.Dirs[at].Parent]
					d.Flags = d.Flags&^DirDomain | t.Dirs[at].Flags&(DirDomain|DirBadName)
				} else {
					d.Parent += base
				}
				out.Dirs = append(out.Dirs, d)
			}
		}
		if in[i] {
			remap[i] = -1
			continue
		}
		d := t.Dirs[i]
		if i > 0 {
			d.Parent = remap[d.Parent]
		}
		remap[i] = int32(len(out.Dirs))
		out.Dirs = append(out.Dirs, d)
	}
	for _, f := range t.Files {
		if f.Dir = remap[f.Dir]; f.Dir >= 0 {
			out.Files = append(out.Files, f)
		}
	}
	for _, f := range sub.Files {
		f.Dir += base
		out.Files = append(out.Files, f)
	}
	for _, c := range t.Cells {
		if c.Dir = remap[c.Dir]; c.Dir >= 0 {
			out.Cells = append(out.Cells, c)
		}
	}
	for _, c := range sub.Cells {
		c.Dir += base
		c.Ext = extMap[c.Ext]
		out.Cells = append(out.Cells, c)
	}
	for _, l := range t.Links {
		l.Dir, l.Domain = remap[l.Dir], remap[l.Domain]
		if l.Dir >= 0 && l.Domain >= 0 {
			out.Links = append(out.Links, l)
		}
	}
	// sub의 맨 위 폴더가 속한 장치는 원래 트리의 장치다(그 폴더가 장치의 시작이면 자기 자신).
	dom := out.domain(base)
	for _, l := range sub.Links {
		l.Dir += base
		if l.Domain == 0 {
			l.Domain = dom
		} else {
			l.Domain += base
		}
		out.Links = append(out.Links, l)
	}
	out.sum()
	out.limit(MaxDirs, MaxFiles, nil)
	return out
}

// SeenOutside는 폴더 at 밖에서 이미 센 하드 링크의 inode 번호다(at의 맨 위와 같은 장치만). 그 폴더만 다시 스캔할 때
// 다시 세지 않게 Builder에 넘긴다.
func (t *Tree) SeenOutside(at int32) map[uint64]bool {
	dom := t.domain(at)
	if dom == at && at != 0 {
		return nil
	}
	in := t.within(at)
	out := map[uint64]bool{}
	for _, l := range t.Links {
		if l.Domain == dom && !in[l.Dir] {
			out[l.Ino] = true
		}
	}
	return out
}

// limit는 폴더와 파일을 상한까지 줄인다. 작은 것부터 상위 폴더의 작은 파일 합계(Cell)에 묶는다. open은 아직 읽는
// 중이라 합계가 덜 된 폴더이며 줄이지 않는다(번호가 바뀌면 그 자리에서 고친다).
//
// 폴더 크기는 하위 폴더보다 작을 수 없으므로 크기가 작은 것(같으면 번호가 큰 것)부터 고르면 남는 폴더의 부모도 남는다.
// 하위 폴더를 먼저 다 읽은 폴더만 닫히므로 합계가 덜 된 폴더는 open에만 있다.
func (t *Tree) limit(maxDirs, maxFiles int, open []int32) {
	if len(t.Files) > maxFiles {
		sizes := make([]int32, len(t.Files))
		for i := range sizes {
			sizes[i] = int32(i)
		}
		slices.SortFunc(sizes, func(a, b int32) int {
			return cmp.Or(cmp.Compare(t.Files[b].Size, t.Files[a].Size), cmp.Compare(a, b))
		})
		drop := make([]bool, len(t.Files))
		for _, i := range sizes[maxFiles:] {
			drop[i] = true
		}
		t.foldFiles(func(i int) bool { return drop[i] })
	}
	if len(t.Dirs) <= maxDirs {
		return
	}
	pinned := make([]bool, len(t.Dirs))
	for _, d := range open {
		pinned[d] = true
	}
	for i := len(t.Dirs) - 1; i >= 0; i-- {
		// 장치의 시작은 하드 링크를 구분하는 기준이라 남긴다.
		if i == 0 || t.Dirs[i].Flags&DirDomain != 0 {
			pinned[i] = true
		}
		if pinned[i] && i > 0 {
			pinned[t.Dirs[i].Parent] = true
		}
	}
	order := make([]int32, 0, len(t.Dirs))
	kept := 0
	for i := range t.Dirs {
		if pinned[i] {
			kept++
		} else {
			order = append(order, int32(i))
		}
	}
	slices.SortFunc(order, func(a, b int32) int {
		return cmp.Or(cmp.Compare(t.Dirs[b].Size, t.Dirs[a].Size), cmp.Compare(a, b))
	})
	room := max(maxDirs-kept, 0)
	gone := make([]bool, len(t.Dirs))
	for _, i := range order[min(room, len(order)):] {
		gone[i] = true
	}
	// into는 폴더마다 남은 폴더 가운데 가장 가까운 것(새 번호)이다.
	into := make([]int32, len(t.Dirs))
	dirs := t.Dirs[:0:0]
	for i := range t.Dirs {
		d := t.Dirs[i]
		if gone[i] {
			into[i] = into[d.Parent]
			p := &dirs[into[i]]
			p.Own += d.Own
			p.Folded += d.Folded + 1
			p.Flags |= d.Flags & DirUnreadable
			continue
		}
		if i > 0 {
			d.Parent = into[d.Parent]
		}
		into[i] = int32(len(dirs))
		dirs = append(dirs, d)
	}
	t.foldFiles(func(i int) bool { return gone[t.Files[i].Dir] })
	t.Dirs = dirs
	for i := range t.Files {
		t.Files[i].Dir = into[t.Files[i].Dir]
	}
	for i := range t.Cells {
		t.Cells[i].Dir = into[t.Cells[i].Dir]
	}
	t.mergeCells()
	for i := range t.Links {
		t.Links[i].Dir, t.Links[i].Domain = into[t.Links[i].Dir], into[t.Links[i].Domain]
	}
	for i := range open {
		open[i] = into[open[i]]
	}
}

// foldFiles는 drop인 파일을 이름 없는 합계로 바꾼다.
func (t *Tree) foldFiles(drop func(int) bool) {
	ids := t.extIDs()
	kept := t.Files[:0:0]
	for i, f := range t.Files {
		if !drop(i) {
			kept = append(kept, f)
			continue
		}
		t.Cells = append(t.Cells, Cell{Dir: f.Dir, Ext: t.extID(ids, f.Name), UID: f.UID, Age: AgeOf(t.At, f.MTime), N: 1, Size: f.Size})
	}
	t.Files = kept
	t.mergeCells()
}

// mergeCells는 폴더·확장자·기간·소유자가 같은 합계를 하나로 합친다.
func (t *Tree) mergeCells() {
	slices.SortFunc(t.Cells, func(a, b Cell) int {
		return cmp.Or(cmp.Compare(a.Dir, b.Dir), cmp.Compare(a.Ext, b.Ext), cmp.Compare(a.Age, b.Age), cmp.Compare(a.UID, b.UID))
	})
	out := t.Cells[:0]
	for _, c := range t.Cells {
		if n := len(out); n > 0 && out[n-1].Dir == c.Dir && out[n-1].Ext == c.Ext && out[n-1].Age == c.Age && out[n-1].UID == c.UID {
			out[n-1].N += c.N
			out[n-1].Size += c.Size
			continue
		}
		out = append(out, c)
	}
	t.Cells = out
}
