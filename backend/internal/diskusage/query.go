package diskusage

import (
	"cmp"
	"container/heap"
	"path"
	"slices"
	"strings"

	"maru/backend/internal/api"
	"maru/backend/internal/files"
)

// View는 조회할 결과 하나다. Root는 대상의 절대 경로다. Base는 비교할 이전 결과이고 없으면 nil이다.
type View struct {
	Root string
	Tree *Tree
	Base *Tree
}

// abs는 상대 경로를 절대 경로로 바꾼다.
func (v View) abs(rel string) string { return path.Join(v.Root, rel) }

// Rel은 대상 안의 절대 경로를 상대 경로로 바꾼다. 대상 밖이면 false다.
func Rel(root, p string) (string, bool) {
	if p == root {
		return "", true
	}
	prefix := strings.TrimSuffix(root, "/") + "/"
	if rel, ok := strings.CutPrefix(p, prefix); ok && rel != "" {
		return rel, true
	}
	return "", false
}

func ms(sec int64) int64 { return sec * 1000 }

func ptr(v int64) *int64 { return &v }

// ChildSort는 하위 항목의 순서다. By는 api.DiskUsageSort* 가운데 하나다.
type ChildSort struct {
	By  string
	Asc bool
}

// BySize는 기본 순서(큰 것부터)다.
var BySize = ChildSort{By: api.DiskUsageSortSize}

// compare는 a와 b의 순서다. 견줄 값이 없는 항목(이름 없는 묶음의 이름, 증가량을 모르는 항목)은 방향과 관계없이
// 뒤에 둔다. 이름순은 파일 탐색기처럼 폴더를 먼저 둔다.
func (s ChildSort) compare(a, b api.DiskUsageItem) int {
	last := func(a, b bool) int {
		switch {
		case a == b:
			return 0
		case a:
			return 1
		}
		return -1
	}
	c := 0
	switch s.By {
	case api.DiskUsageSortName:
		if l := cmp.Or(last(a.Type == "small", b.Type == "small"), last(a.Type != "dir", b.Type != "dir")); l != 0 {
			return l
		}
		c = files.CompareNames(a.Name, b.Name)
	case api.DiskUsageSortDelta:
		if a.Delta == nil || b.Delta == nil {
			return last(a.Delta == nil, b.Delta == nil)
		}
		c = cmp.Compare(*a.Delta, *b.Delta)
	case api.DiskUsageSortFiles:
		c = cmp.Compare(a.Files, b.Files)
	default:
		c = cmp.Compare(a.Size, b.Size)
	}
	if !s.Asc {
		c = -c
	}
	return c
}

// Children은 폴더 rel 바로 안의 항목을 sort 순서로 offset에서 limit개 준다. 폴더가 없으면 false다.
func (v View) Children(rel string, sort ChildSort, offset, limit int) (api.DiskUsageChildren, bool) {
	t := v.Tree
	d, ok := t.Find(rel)
	if !ok {
		return api.DiskUsageChildren{}, false
	}
	// 비교 결과에서 같은 폴더의 이름별 크기. 비교 결과에 그 폴더가 없으면 모두 새로 생긴 것이다.
	var dirsBefore, filesBefore map[string]int64
	smallBefore, hasBase := int64(0), v.Base != nil
	if hasBase {
		dirsBefore, filesBefore = map[string]int64{}, map[string]int64{}
		if b, ok := v.Base.Find(rel); ok {
			for _, k := range v.Base.subdirs(b) {
				dirsBefore[v.Base.Dirs[k].Name] = v.Base.Dirs[k].Size
			}
			for _, k := range v.Base.filesIn(b) {
				filesBefore[v.Base.Files[k].Name] = v.Base.Files[k].Size
			}
			_, smallBefore = v.Base.small(b)
		}
	}
	dirs, files := t.subdirs(d), t.filesIn(d)
	n, size := t.small(d)
	total := len(dirs) + len(files)
	small := n > 0 || t.Dirs[d].Folded > 0
	if small {
		total++
	}
	// 폴더와 파일은 각각 큰 것부터 놓여 있으므로 기본 순서면 필요한 만큼만 합친다. 다른 순서는 모두 합친 뒤 정렬한다.
	need := total
	if sort == BySize {
		need = min(total, offset+limit)
	}
	items := make([]api.DiskUsageItem, 0, need)
	i, j, done := 0, 0, !small
	for len(items) < need && (i < len(dirs) || j < len(files) || !done) {
		ds, fs, ss := int64(-1), int64(-1), int64(-1)
		if i < len(dirs) {
			ds = t.Dirs[dirs[i]].Size
		}
		if j < len(files) {
			fs = t.Files[files[j]].Size
		}
		if !done {
			ss = size
		}
		switch {
		case ds >= fs && ds >= ss:
			it := v.dirItem(dirs[i], dirsBefore)
			i++
			it.Rank = i + j
			items = append(items, it)
		case fs >= ss:
			f := t.Files[files[j]]
			it := api.DiskUsageItem{Name: f.Name, Type: "file", Size: f.Size, Files: 1, MTime: ms(f.MTime), UID: f.UID, BadName: f.BadName}
			// 1MiB를 넘나든 파일은 비교 결과에 이름이 없을 수 있다. 그때는 새 파일처럼 보인다.
			if hasBase && !f.BadName {
				it.Delta = ptr(f.Size - filesBefore[f.Name])
			}
			j++
			it.Rank = i + j
			items = append(items, it)
		default:
			it := api.DiskUsageItem{Type: "small", Size: size, Files: n, Dirs: t.Dirs[d].Folded}
			if hasBase {
				it.Delta = ptr(size - smallBefore)
			}
			items = append(items, it)
			done = true
		}
	}
	if sort != BySize {
		slices.SortStableFunc(items, sort.compare)
	}
	from := min(offset, len(items))
	return api.DiskUsageChildren{Dir: v.abs(rel), Size: t.Dirs[d].Size, Total: total, Items: items[from:min(from+limit, len(items))]}, true
}

func (v View) dirItem(k int32, before map[string]int64) api.DiskUsageItem {
	t, d := v.Tree, v.Tree.Dirs[k]
	it := api.DiskUsageItem{Name: d.Name, Type: "dir", Size: d.Size, Files: d.Files, Dirs: d.Dirs, MTime: ms(d.MTime), UID: d.UID,
		Unreadable: d.Flags&DirUnreadable != 0, Skipped: d.Flags&DirSkipped != 0, BadName: d.Flags&DirBadName != 0}
	it.More = len(t.subdirs(k))+len(t.filesIn(k))+len(t.cellsIn(k)) > 0
	if before != nil && !it.BadName && !it.Skipped {
		it.Delta = ptr(d.Size - before[d.Name])
	}
	return it
}

// mapNode는 Map이 펼치는 중인 항목이다.
type mapNode struct {
	typ   string
	dir   int32
	name  string
	rel   string
	ok    bool
	size  int64
	depth int
	kids  []*mapNode
}

type nodeHeap []*mapNode

func (h nodeHeap) Len() int           { return len(h) }
func (h nodeHeap) Less(i, j int) bool { return h[i].size > h[j].size }
func (h nodeHeap) Swap(i, j int)      { h[i], h[j] = h[j], h[i] }
func (h *nodeHeap) Push(x any)        { *h = append(*h, x.(*mapNode)) }
func (h *nodeHeap) Pop() any {
	o := *h
	x := o[len(o)-1]
	*h = o[:len(o)-1]
	return x
}

const (
	// mapNodes는 그래프에 주는 최대 항목 수, mapDepth는 펼치는 깊이다(원형 그래프의 고리 수).
	mapNodes = 500
	mapDepth = 4
	// mapMinShare는 따로 그리는 최소 비율의 역수다. 더 작은 항목은 나머지로 묶는다.
	mapMinShare = 600
)

// Map은 폴더 rel 아래를 큰 것부터 펼친 트리다. uid가 있으면 그 소유자의 것만 센다. 폴더가 없으면 false다.
func (v View) Map(rel string, uid *uint32) (api.DiskUsageNode, bool) {
	t := v.Tree
	top, ok := t.Find(rel)
	if !ok {
		return api.DiskUsageNode{}, false
	}
	sizes := func(k int32) int64 { return t.Dirs[k].Size }
	if uid != nil {
		own := t.ownedBy(*uid)
		sizes = func(k int32) int64 { return own[k] }
	}
	root := &mapNode{typ: "dir", dir: top, name: path.Base(v.abs(rel)), rel: rel, ok: true, size: sizes(top)}
	h := &nodeHeap{root}
	count, least := 1, max(root.size/mapMinShare, 1)
	for h.Len() > 0 && count < mapNodes {
		n := heap.Pop(h).(*mapNode)
		if n.typ != "dir" || n.depth >= mapDepth {
			continue
		}
		left := n.size
		add := func(k *mapNode) bool {
			if k.size < least || count >= mapNodes {
				return false
			}
			k.depth = n.depth + 1
			n.kids = append(n.kids, k)
			left -= k.size
			count++
			if k.typ == "dir" {
				heap.Push(h, k)
			}
			return true
		}
		kids := t.subdirs(n.dir)
		if uid != nil {
			kids = slices.Clone(kids)
			slices.SortFunc(kids, func(a, b int32) int { return cmp.Compare(sizes(b), sizes(a)) })
		}
		for _, k := range kids {
			d := t.Dirs[k]
			if !add(&mapNode{typ: "dir", dir: k, name: d.Name, rel: path.Join(n.rel, d.Name), ok: n.ok && d.Flags&DirBadName == 0, size: sizes(k)}) {
				break
			}
		}
		for _, k := range t.filesIn(n.dir) {
			f := t.Files[k]
			if uid != nil && f.UID != *uid {
				continue
			}
			if !add(&mapNode{typ: "file", name: f.Name, rel: path.Join(n.rel, f.Name), ok: n.ok && !f.BadName, size: f.Size}) {
				break
			}
		}
		if uid == nil {
			if _, s := t.small(n.dir); s >= least && count < mapNodes {
				n.kids = append(n.kids, &mapNode{typ: "small", size: s})
				left -= s
				count++
			}
		}
		if len(n.kids) > 0 && left >= least {
			n.kids = append(n.kids, &mapNode{typ: "rest", size: left})
		}
		slices.SortStableFunc(n.kids, func(a, b *mapNode) int {
			// 나머지는 언제나 끝에 둔다.
			if (a.typ == "rest") != (b.typ == "rest") {
				if a.typ == "rest" {
					return 1
				}
				return -1
			}
			return cmp.Compare(b.size, a.size)
		})
	}
	return v.node(root), true
}

func (v View) node(n *mapNode) api.DiskUsageNode {
	out := api.DiskUsageNode{Name: n.name, Type: n.typ, Size: n.size}
	if n.ok {
		out.Path = v.abs(n.rel)
	}
	for _, k := range n.kids {
		out.Children = append(out.Children, v.node(k))
	}
	return out
}

// ownedBy는 폴더마다 uid가 소유한 크기다(하위 폴더 포함).
func (t *Tree) ownedBy(uid uint32) []int64 {
	out := make([]int64, len(t.Dirs))
	for i := range t.Dirs {
		if t.Dirs[i].UID == uid {
			out[i] = t.Dirs[i].Own
		}
	}
	for i := range t.Files {
		if t.Files[i].UID == uid {
			out[t.Files[i].Dir] += t.Files[i].Size
		}
	}
	for i := range t.Cells {
		if t.Cells[i].UID == uid {
			out[t.Cells[i].Dir] += t.Cells[i].Size
		}
	}
	for i := len(t.Dirs) - 1; i > 0; i-- {
		out[t.Dirs[i].Parent] += out[i]
	}
	return out
}

// FileFilter는 큰 파일 목록의 조건이다. 빈 값은 거르지 않는다.
type FileFilter struct {
	// Dir은 이 상대 경로의 폴더 안만 본다.
	Dir string
	// Kind는 종류, Ext는 확장자다(ExtSet이면 빈 확장자도 조건이다).
	Kind   string
	Ext    string
	ExtSet bool
	// MinSize는 최소 크기, MinAge는 기간 번호의 하한이다.
	MinSize int64
	MinAge  int
	UID     *uint32
	// Query는 이름에 든 글자다(대소문자 무시).
	Query string
	// Oldest면 오래된 것부터, 아니면 큰 것부터다.
	Oldest bool
}

// Files는 조건에 맞는 파일(MinFile 이상)을 offset에서 limit개 준다. Dir의 폴더가 없으면 false다.
func (v View) Files(f FileFilter, offset, limit int) (api.DiskUsageFiles, bool) {
	t := v.Tree
	var in []bool
	if f.Dir != "" {
		d, ok := t.Find(f.Dir)
		if !ok {
			return api.DiskUsageFiles{}, false
		}
		in = t.within(d)
	}
	q := strings.ToLower(f.Query)
	out := api.DiskUsageFiles{Items: []api.DiskUsageFile{}, MinSize: MinFile}
	var hits []int32
	for _, i := range t.index().filesBySize {
		x := &t.Files[i]
		if x.Size < f.MinSize {
			break
		}
		if in != nil && !in[x.Dir] || f.UID != nil && x.UID != *f.UID || int(AgeOf(t.At, x.MTime)) < f.MinAge {
			continue
		}
		if f.Kind != "" || f.ExtSet {
			e := ExtOf(x.Name)
			if f.ExtSet && e != f.Ext || f.Kind != "" && KindOf(e) != f.Kind {
				continue
			}
		}
		if q != "" && !strings.Contains(strings.ToLower(x.Name), q) {
			continue
		}
		out.Size += x.Size
		hits = append(hits, i)
	}
	out.Total = len(hits)
	if f.Oldest {
		slices.SortStableFunc(hits, func(a, b int32) int { return cmp.Compare(t.Files[a].MTime, t.Files[b].MTime) })
	}
	for _, i := range hits[min(offset, len(hits)):min(offset+limit, len(hits))] {
		x := t.Files[i]
		dir, ok := t.Path(x.Dir)
		out.Items = append(out.Items, api.DiskUsageFile{Name: x.Name, Dir: v.abs(dir), Size: x.Size, MTime: ms(x.MTime), UID: x.UID,
			BadName: x.BadName || !ok})
	}
	return out, true
}

// tally는 합계 하나다.
type tally struct{ size, files int64 }

func (t *Tree) byExt() map[string]tally {
	out := map[string]tally{}
	add := func(e string, size, n int64) {
		v := out[e]
		v.size += size
		v.files += n
		out[e] = v
	}
	for i := range t.Files {
		add(ExtOf(t.Files[i].Name), t.Files[i].Size, 1)
	}
	for i := range t.Cells {
		add(t.Exts[t.Cells[i].Ext], t.Cells[i].Size, t.Cells[i].N)
	}
	return out
}

// maxKindExts는 종류 하나에 따로 보이는 확장자 수다. 나머지는 묶는다.
const maxKindExts = 12

// Kinds는 파일 종류별 합계다(큰 것부터). 폴더 자신의 크기는 넣지 않는다.
func (v View) Kinds() []api.DiskUsageKind {
	now := v.Tree.byExt()
	var before map[string]tally
	if v.Base != nil {
		before = v.Base.byExt()
	}
	exts := map[string][]string{}
	seen := map[string]bool{}
	for _, m := range []map[string]tally{now, before} {
		for e := range m {
			if !seen[e] {
				seen[e] = true
				exts[KindOf(e)] = append(exts[KindOf(e)], e)
			}
		}
	}
	mk := func(s, n, was int64) api.DiskUsageGroup {
		g := api.DiskUsageGroup{Size: s, Files: n}
		if v.Base != nil {
			g.Delta = ptr(s - was)
		}
		return g
	}
	out := []api.DiskUsageKind{}
	for _, kind := range Kinds {
		list := exts[kind]
		if len(list) == 0 {
			continue
		}
		slices.SortFunc(list, func(a, b string) int { return cmp.Or(cmp.Compare(now[b].size, now[a].size), strings.Compare(a, b)) })
		k := api.DiskUsageKind{Kind: kind, Exts: []api.DiskUsageExt{}}
		var sum, was, rest, restWas tally
		others := 0
		for i, e := range list {
			n, b := now[e], before[e]
			sum.size, sum.files, was.size = sum.size+n.size, sum.files+n.files, was.size+b.size
			if i < maxKindExts {
				k.Exts = append(k.Exts, api.DiskUsageExt{Ext: e, DiskUsageGroup: mk(n.size, n.files, b.size)})
				continue
			}
			others++
			rest.size, rest.files, restWas.size = rest.size+n.size, rest.files+n.files, restWas.size+b.size
		}
		if others > 0 {
			k.Exts = append(k.Exts, api.DiskUsageExt{Others: others, DiskUsageGroup: mk(rest.size, rest.files, restWas.size)})
		}
		k.DiskUsageGroup = mk(sum.size, sum.files, was.size)
		out = append(out, k)
	}
	slices.SortStableFunc(out, func(a, b api.DiskUsageKind) int { return cmp.Compare(b.Size, a.Size) })
	return out
}

// Ages는 기간마다의 합계다(AgeBuckets개, 최근 것부터).
func (v View) Ages() []api.DiskUsageGroup {
	out := make([]api.DiskUsageGroup, AgeBuckets)
	t := v.Tree
	for i := range t.Files {
		g := &out[AgeOf(t.At, t.Files[i].MTime)]
		g.Size += t.Files[i].Size
		g.Files++
	}
	for i := range t.Cells {
		g := &out[t.Cells[i].Age]
		g.Size += t.Cells[i].Size
		g.Files += t.Cells[i].N
	}
	return out
}

func (t *Tree) byOwner() map[uint32]tally {
	out := map[uint32]tally{}
	add := func(uid uint32, size, n int64) {
		v := out[uid]
		v.size += size
		v.files += n
		out[uid] = v
	}
	for i := range t.Dirs {
		if t.Dirs[i].Flags&DirSkipped == 0 {
			add(t.Dirs[i].UID, t.Dirs[i].Own, 0)
		}
	}
	for i := range t.Files {
		add(t.Files[i].UID, t.Files[i].Size, 1)
	}
	for i := range t.Cells {
		add(t.Cells[i].UID, t.Cells[i].Size, t.Cells[i].N)
	}
	return out
}

// Owners는 소유자별 합계다(큰 것부터). 이름은 부르는 쪽이 채운다.
func (v View) Owners() []api.DiskUsageOwner {
	now := v.Tree.byOwner()
	var before map[uint32]tally
	if v.Base != nil {
		before = v.Base.byOwner()
	}
	out := []api.DiskUsageOwner{}
	for uid, n := range now {
		o := api.DiskUsageOwner{UID: uid, DiskUsageGroup: api.DiskUsageGroup{Size: n.size, Files: n.files}}
		if v.Base != nil {
			o.Delta = ptr(n.size - before[uid].size)
		}
		out = append(out, o)
	}
	for uid, b := range before {
		if _, ok := now[uid]; !ok {
			out = append(out, api.DiskUsageOwner{UID: uid, DiskUsageGroup: api.DiskUsageGroup{Delta: ptr(-b.size)}})
		}
	}
	slices.SortFunc(out, func(a, b api.DiskUsageOwner) int {
		return cmp.Or(cmp.Compare(b.Size, a.Size), cmp.Compare(a.UID, b.UID))
	})
	return out
}

const (
	// growthItems는 증가량 목록의 최대 항목 수, growthMin은 보이는 최소 차이다.
	growthItems = 200
	growthMin   = 1 << 20
)

// Growth는 비교 결과와 크기가 달라진 폴더다(차이가 큰 것부터). 차이를 가장 잘 설명하는 폴더만 고른다: 차이가 하위 폴더
// 몇 곳에서 온 것이면 그 하위 폴더만 보이고 상위 폴더는 보이지 않는다.
func (v View) Growth() (delta int64, items []api.DiskUsageGrowthItem) {
	items = []api.DiskUsageGrowthItem{}
	if v.Base == nil {
		return 0, items
	}
	a, b := v.Base, v.Tree
	delta = b.Dirs[0].Size - a.Dirs[0].Size
	abs64 := func(x int64) int64 { return max(x, -x) }
	least := max(growthMin, a.Dirs[0].Size/10_000)
	type pair struct {
		name          string
		before, after int32
	}
	var walk func(rel string, x, y int32)
	walk = func(rel string, x, y int32) {
		names := map[string]*pair{}
		var order []*pair
		at := func(name string) *pair {
			p := names[name]
			if p == nil {
				p = &pair{name: name, before: -1, after: -1}
				names[name] = p
				order = append(order, p)
			}
			return p
		}
		for _, k := range b.subdirs(y) {
			if b.Dirs[k].Flags&(DirBadName|DirSkipped) == 0 {
				at(b.Dirs[k].Name).after = k
			}
		}
		for _, k := range a.subdirs(x) {
			if a.Dirs[k].Flags&(DirBadName|DirSkipped) == 0 {
				at(a.Dirs[k].Name).before = k
			}
		}
		left := b.Dirs[y].Size - a.Dirs[x].Size
		whole := left
		for _, p := range order {
			var was, is int64
			if p.before >= 0 {
				was = a.Dirs[p.before].Size
			}
			if p.after >= 0 {
				is = b.Dirs[p.after].Size
			}
			if abs64(is-was) < least {
				continue
			}
			left -= is - was
			sub := path.Join(rel, p.name)
			switch {
			case p.before < 0:
				items = append(items, api.DiskUsageGrowthItem{Path: v.abs(sub), State: "new", After: is})
			case p.after < 0:
				items = append(items, api.DiskUsageGrowthItem{Path: v.abs(sub), State: "gone", Before: was})
			default:
				walk(sub, p.before, p.after)
			}
		}
		// 하위 폴더로 설명되지 않는 차이(이 폴더 바로 안의 파일, 작은 변화의 합)가 클 때만 이 폴더를 보인다.
		if abs64(left) >= least && abs64(left)*2 >= abs64(whole) {
			items = append(items, api.DiskUsageGrowthItem{Path: v.abs(rel), Before: a.Dirs[x].Size, After: b.Dirs[y].Size})
		}
	}
	walk("", 0, 0)
	slices.SortStableFunc(items, func(p, q api.DiskUsageGrowthItem) int {
		return cmp.Compare(abs64(q.After-q.Before), abs64(p.After-p.Before))
	})
	return delta, items[:min(len(items), growthItems)]
}
