package diskusage

import (
	"errors"
	"fmt"
	"math/rand/v2"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"maru/backend/internal/api"
)

const (
	mib = int64(1 << 20)
	at  = int64(1_800_000_000)
	day = int64(86400)
)

// node는 시험용 가짜 파일 시스템의 항목이다. kids가 nil이 아니면 폴더다.
type node struct {
	name  string
	size  int64
	uid   int
	age   int64
	ino   int
	dev   int
	extra string
	kids  []*node
}

func file(name string, size int64) *node { return &node{name: name, size: size} }

func dir(name string, kids ...*node) *node {
	if kids == nil {
		kids = []*node{}
	}
	return &node{name: name, size: 4096, kids: kids}
}

func (n *node) json(b *strings.Builder) {
	info := fmt.Sprintf(`{"name":%q,"asize":%d,"dsize":%d,"uid":%d,"gid":100,"mode":33188,"mtime":%d`, n.name, n.size, n.size, n.uid, at-n.age*day)
	if n.dev != 0 {
		info += fmt.Sprintf(`,"dev":%d`, n.dev)
	}
	if n.ino != 0 {
		info += fmt.Sprintf(`,"ino":%d,"hlnkc":true,"nlink":2`, n.ino)
	}
	info += n.extra + "}"
	if n.kids == nil {
		b.WriteString(info)
		return
	}
	b.WriteString("[" + info)
	for _, k := range n.kids {
		b.WriteString(",\n")
		k.json(b)
	}
	b.WriteString("]")
}

func export(n *node) string {
	var b strings.Builder
	b.WriteString(`[1,2,{"progname":"ncdu","progver":"1.22","timestamp":1},` + "\n")
	n.json(&b)
	b.WriteString("]")
	return b.String()
}

func build(t *testing.T, n *node) *Tree {
	t.Helper()
	b := NewBuilder(at, nil)
	if err := b.Read(strings.NewReader(export(n)), nil); err != nil {
		t.Fatal(err)
	}
	return b.Finish()
}

func sample() *node {
	old := file("옛 자료.zip", 30*mib)
	old.age = 2000
	r := dir("/srv/disk",
		dir("미디어", dir("영화", file("가.mkv", 100*mib), file("나.MKV", 50*mib), file("자막.srt", 2000)), file("표지.jpg", 3*mib)),
		dir("백업", old, file(".hidden", 10), file("log.1", 20)),
		dir("빈 폴더"),
		file("메모.txt", 500),
	)
	r.dev = 10
	return r
}

func TestBuild(t *testing.T) {
	tr := build(t, sample())
	root := tr.Dirs[0]
	want := 5*4096 + 183*mib + 2000 + 10 + 20 + 500
	if root.Size != want || root.Files != 8 || root.Dirs != 4 || root.Name != "" {
		t.Fatalf("root = %+v, want size %d", root, want)
	}
	d, ok := tr.Find("미디어/영화")
	if !ok || tr.Dirs[d].Size != 150*mib+2000+4096 || tr.Dirs[d].Files != 3 {
		t.Fatalf("영화 = %v %+v", ok, tr.Dirs[d])
	}
	if rel, ok := tr.Path(d); rel != "미디어/영화" || !ok {
		t.Errorf("path = %q", rel)
	}
	if _, ok := tr.Find("없음"); ok {
		t.Error("없는 폴더를 찾음")
	}
	if f, ok := tr.FindFile("미디어/표지.jpg"); !ok || tr.Files[f].Size != 3*mib {
		t.Error("파일을 찾지 못함")
	}
	if n, size := tr.small(d); n != 1 || size != 2000 {
		t.Errorf("small = %d, %d", n, size)
	}
}

func TestReadErrorsAndExcluded(t *testing.T) {
	locked := dir("잠김")
	locked.extra = `,"read_error":true`
	mnt := file("mnt", 0)
	mnt.extra = `,"excluded":"pattern"`
	tr := build(t, dir("/srv/d", locked, mnt, file("a", 10)))
	if tr.Unreadable() != 1 {
		t.Errorf("unreadable = %d", tr.Unreadable())
	}
	d, ok := tr.Find("mnt")
	if !ok || tr.Dirs[d].Flags&DirSkipped == 0 || tr.Dirs[d].Size != 0 {
		t.Errorf("mnt = %v %+v", ok, tr.Dirs[d])
	}
}

func TestBadNames(t *testing.T) {
	s := strings.Replace(export(dir("/srv/d", dir("X1", file("a.bin", 2*mib)), dir("X2"))), "X1", "x\xff", 1)
	s = strings.Replace(s, "X2", "x\xfe", 1)
	b := NewBuilder(at, nil)
	if err := b.Read(strings.NewReader(s), nil); err != nil {
		t.Fatal(err)
	}
	tr := b.Finish()
	if len(tr.Dirs) != 3 || tr.Dirs[1].Flags&DirBadName == 0 || tr.Dirs[2].Flags&DirBadName == 0 {
		t.Fatalf("dirs = %+v", tr.Dirs)
	}
	if _, ok := tr.Find(tr.Dirs[1].Name); ok {
		t.Error("깨진 이름을 경로로 찾음")
	}
	if _, ok := tr.Path(1); ok {
		t.Error("깨진 이름의 경로를 쓸 수 있다고 함")
	}
	v := View{Root: "/srv/d", Tree: tr, Base: tr}
	c, _ := v.Children("", BySize, 0, 10)
	if !c.Items[0].BadName || c.Items[0].Delta != nil {
		t.Errorf("item = %+v", c.Items[0])
	}
	fs, _ := v.Files(FileFilter{}, 0, 10)
	if !fs.Items[0].BadName {
		t.Error("깨진 폴더 안의 파일을 다룰 수 있다고 함")
	}
}

func TestHardLinks(t *testing.T) {
	a, b, c := file("a", 5*mib), file("b", 5*mib), file("c", 5*mib)
	a.ino, b.ino, c.ino = 7, 7, 7
	// 하위 볼륨은 inode 번호가 겹칠 수 있다.
	sub := dir("sub", c)
	sub.dev = 11
	root := dir("/srv/d", dir("one", a), dir("two", b), sub)
	root.dev = 10
	tr := build(t, root)
	if got, want := tr.Dirs[0].Size, 10*mib+4*4096; got != want {
		t.Errorf("size = %d, want %d", got, want)
	}
	if tr.Dirs[0].Files != 3 || len(tr.Links) != 2 {
		t.Errorf("files = %d, links = %+v", tr.Dirs[0].Files, tr.Links)
	}
	two, _ := tr.Find("two")
	if out := tr.SeenOutside(two); !out[7] || len(out) != 1 {
		t.Errorf("outside(two) = %v", out)
	}
	one, _ := tr.Find("one")
	if out := tr.SeenOutside(one); len(out) != 0 {
		t.Errorf("outside(one) = %v", out)
	}
	s, _ := tr.Find("sub")
	if out := tr.SeenOutside(s); len(out) != 0 {
		t.Errorf("outside(sub) = %v", out)
	}
}

func TestIncomplete(t *testing.T) {
	full := export(sample())
	for _, cut := range []int{0, 10, 60, len(full) / 2, len(full) - 2, len(full) - 1} {
		b := NewBuilder(at, nil)
		if err := b.Read(strings.NewReader(full[:cut]), nil); !errors.Is(err, ErrIncomplete) {
			t.Errorf("cut %d: err = %v", cut, err)
		}
		if b.Started() {
			b.Finish()
		}
	}
	for _, bad := range []string{`[2,0,{},[{"name":"/"}]]`, `{}`, `[1,2,{},{"name":"x"}]`, `[1,2,{}]`, `[1,2,{},[{"name":"/"},5]]`} {
		b := NewBuilder(at, nil)
		if err := b.Read(strings.NewReader(bad), nil); err == nil || errors.Is(err, ErrIncomplete) {
			t.Errorf("%s: err = %v", bad, err)
		}
	}
}

// randomTree는 임의의 폴더 구조다.
func randomTree(r *rand.Rand, depth int) []*node {
	var out []*node
	for i := range r.IntN(5) + 1 {
		if depth > 0 && r.IntN(2) == 0 {
			out = append(out, dir(fmt.Sprintf("d%d", i), randomTree(r, depth-1)...))
			continue
		}
		size := r.Int64N(3 * mib)
		f := file(fmt.Sprintf("f%d.%s", i, []string{"mkv", "txt", "zip", ""}[r.IntN(4)]), size)
		f.uid, f.age = 1000+r.IntN(2), int64(r.IntN(3000))
		if r.IntN(6) == 0 {
			f.ino = 1 + r.IntN(4)
			f.size = int64(f.ino) * mib
		}
		out = append(out, f)
	}
	return out
}

// check는 조회 결과의 합이 서로 맞는지 본다.
func check(t *testing.T, tr *Tree) {
	t.Helper()
	for i, d := range tr.Dirs {
		if i > 0 && int(d.Parent) >= i {
			t.Fatalf("부모가 뒤에 있음: %d → %d", i, d.Parent)
		}
		sum := d.Own
		for _, k := range tr.subdirs(int32(i)) {
			sum += tr.Dirs[k].Size
		}
		for _, k := range tr.filesIn(int32(i)) {
			sum += tr.Files[k].Size
		}
		_, small := tr.small(int32(i))
		if sum += small; sum != d.Size {
			t.Fatalf("폴더 %d의 합 %d != %d", i, sum, d.Size)
		}
	}
	v := View{Root: "/r", Tree: tr}
	own := int64(0)
	for _, d := range tr.Dirs {
		own += d.Own
	}
	var kinds, ages, owners, files int64
	for _, k := range v.Kinds() {
		kinds += k.Size
		files += k.Files
	}
	for _, g := range v.Ages() {
		ages += g.Size
	}
	for _, o := range v.Owners() {
		owners += o.Size
	}
	if kinds != tr.Dirs[0].Size-own || ages != kinds || owners != tr.Dirs[0].Size || files != tr.Dirs[0].Files {
		t.Fatalf("kinds %d ages %d owners %d files %d, root %+v own %d", kinds, ages, owners, files, tr.Dirs[0], own)
	}
}

func TestLimitKeepsTotals(t *testing.T) {
	for seed := range uint64(60) {
		r := rand.New(rand.NewPCG(seed, 1))
		src := export(dir("/r", randomTree(r, 5)...))
		full := NewBuilder(at, nil)
		if err := full.Read(strings.NewReader(src), nil); err != nil {
			t.Fatal(err)
		}
		a := full.Finish()
		b := NewBuilder(at, nil)
		b.maxDirs, b.maxFiles = 4, 5
		if err := b.Read(strings.NewReader(src), nil); err != nil {
			t.Fatal(err)
		}
		c := b.Finish()
		check(t, a)
		check(t, c)
		if len(c.Dirs) > 4 && len(a.Dirs) > 4 || len(c.Files) > 5 {
			t.Fatalf("seed %d: 상한을 넘음 %d %d", seed, len(c.Dirs), len(c.Files))
		}
		x, y := a.Dirs[0], c.Dirs[0]
		if x.Size != y.Size || x.Files != y.Files || x.Dirs != y.Dirs {
			t.Fatalf("seed %d: %+v != %+v", seed, x, y)
		}
		if fmt.Sprint(a.byOwner()) != fmt.Sprint(c.byOwner()) || fmt.Sprint(View{Tree: a}.Ages()) != fmt.Sprint(View{Tree: c}.Ages()) {
			t.Fatalf("seed %d: 소유자·기간 합계가 달라짐", seed)
		}
		if fmt.Sprint(a.byExt()) != fmt.Sprint(c.byExt()) {
			t.Fatalf("seed %d: 종류 합계가 달라짐\n%v\n%v", seed, a.byExt(), c.byExt())
		}
	}
}

// TestReplace는 폴더 하나를 다시 스캔한 결과가 처음부터 전체를 스캔한 것과 같은지 본다.
func TestReplace(t *testing.T) {
	for seed := range uint64(80) {
		r := rand.New(rand.NewPCG(seed, 2))
		a, b := randomTree(r, 3), randomTree(r, 3)
		rest := randomTree(r, 2)
		mk := func(mid []*node) *node {
			n := dir("/r", dir("앞", rest...), dir("대상", mid...), dir("뒤", file("z.bin", 2*mib)))
			n.dev = 5
			return n
		}
		before, after := build(t, mk(a)), build(t, mk(b))
		id, _ := before.Find("대상")
		sub := dir("/r/대상", b...)
		sub.dev = 5
		sb := NewBuilder(at, before.SeenOutside(id))
		if err := sb.Read(strings.NewReader(export(sub)), nil); err != nil {
			t.Fatal(err)
		}
		got := before.Replace(id, sb.Finish())
		check(t, got)
		g, w := got.Dirs[0], after.Dirs[0]
		if g.Size != w.Size || g.Files != w.Files || g.Dirs != w.Dirs {
			t.Fatalf("seed %d: %+v != %+v", seed, g, w)
		}
		if fmt.Sprint(got.byExt()) != fmt.Sprint(after.byExt()) || fmt.Sprint(got.byOwner()) != fmt.Sprint(after.byOwner()) {
			t.Fatalf("seed %d: 분류 합계가 다름", seed)
		}
		if len(got.Links) != len(after.Links) {
			t.Fatalf("seed %d: 하드 링크 %d != %d", seed, len(got.Links), len(after.Links))
		}
	}
}

func TestWithout(t *testing.T) {
	tr := build(t, sample())
	got, size := tr.Without([]string{"미디어/영화", "백업/옛 자료.zip", "없음", ""})
	check(t, got)
	if want := 180*mib + 2000 + 4096; size != want || got.Dirs[0].Size != tr.Dirs[0].Size-want {
		t.Errorf("size = %d, want %d", size, want)
	}
	if _, ok := got.Find("미디어/영화"); ok {
		t.Error("뺀 폴더가 남음")
	}
	if same, n := tr.Without([]string{"없음"}); same != tr || n != 0 {
		t.Error("뺄 것이 없으면 그대로여야 한다")
	}
}

// TestChildSort는 순서마다 이름과, 순서와 관계없이 같은 크기 순위를 본다.
func TestChildSort(t *testing.T) {
	grown := func(n int64) []*node {
		return []*node{dir("b", file("x.bin", n*mib)), dir("a10", file("x.bin", 20*mib), file("y.bin", 2*mib)), dir("A2", file("x.bin", 5*mib)),
			file("0.mkv", 10*mib), file("작은.txt", 100)}
	}
	base := build(t, dir("/r", append(grown(40), dir("gone", file("x.bin", 3*mib)))...))
	v := View{Root: "/r", Tree: build(t, dir("/r", grown(30)...)), Base: base}
	ranks := map[string]int{"b": 1, "a10": 2, "0.mkv": 3, "A2": 4, "": 0}
	for _, tc := range []struct {
		sort ChildSort
		want []string
	}{
		{BySize, []string{"b", "a10", "0.mkv", "A2", ""}},
		{ChildSort{By: api.DiskUsageSortSize, Asc: true}, []string{"", "A2", "0.mkv", "a10", "b"}},
		// 이름순은 폴더가 먼저이고 묶음은 방향과 관계없이 마지막이다.
		{ChildSort{By: api.DiskUsageSortName, Asc: true}, []string{"A2", "a10", "b", "0.mkv", ""}},
		{ChildSort{By: api.DiskUsageSortName}, []string{"b", "a10", "A2", "0.mkv", ""}},
		{ChildSort{By: api.DiskUsageSortFiles}, []string{"a10", "b", "0.mkv", "A2", ""}},
		{ChildSort{By: api.DiskUsageSortDelta, Asc: true}, []string{"b", "a10", "0.mkv", "A2", ""}},
	} {
		// 두 쪽으로 나눠 받아도 순서가 이어진다.
		one, _ := v.Children("", tc.sort, 0, 2)
		two, _ := v.Children("", tc.sort, 2, 10)
		var got []string
		for _, it := range append(one.Items, two.Items...) {
			got = append(got, it.Name)
			if it.Rank != ranks[it.Name] {
				t.Errorf("%+v: rank of %q = %d", tc.sort, it.Name, it.Rank)
			}
		}
		if len(one.Items) != 2 || one.Total != 5 || !slices.Equal(got, tc.want) {
			t.Errorf("%+v = %q, want %q", tc.sort, got, tc.want)
		}
	}
	// 증가량을 모르는 항목은 방향과 관계없이 뒤에 둔다.
	n := int64(-1)
	known, unknown := api.DiskUsageItem{Delta: &n}, api.DiskUsageItem{}
	for _, asc := range []bool{true, false} {
		if s := (ChildSort{By: api.DiskUsageSortDelta, Asc: asc}); s.compare(known, unknown) >= 0 || s.compare(unknown, known) <= 0 {
			t.Errorf("asc=%v: unknown delta is not last", asc)
		}
	}
}

func TestQueries(t *testing.T) {
	tr := build(t, sample())
	v := View{Root: "/srv/disk", Tree: tr}
	c, ok := v.Children("", BySize, 0, 2)
	if !ok || c.Total != 4 || len(c.Items) != 2 || c.Items[0].Name != "미디어" || c.Items[1].Name != "백업" || !c.Items[0].More {
		t.Fatalf("children = %+v", c)
	}
	c, _ = v.Children("", BySize, 2, 10)
	if len(c.Items) != 2 || c.Items[0].Name != "빈 폴더" || c.Items[0].More || c.Items[1].Type != "small" || c.Items[1].Files != 1 {
		t.Fatalf("children rest = %+v", c.Items)
	}
	if _, ok := v.Children("없음", BySize, 0, 10); ok {
		t.Error("없는 폴더")
	}
	fs, _ := v.Files(FileFilter{Kind: KindVideo}, 0, 10)
	if fs.Total != 2 || fs.Size != 150*mib || fs.Items[0].Name != "가.mkv" || fs.Items[0].Dir != "/srv/disk/미디어/영화" {
		t.Errorf("video = %+v", fs)
	}
	if fs, _ = v.Files(FileFilter{MinAge: 5, Oldest: true}, 0, 10); fs.Total != 1 || fs.Items[0].Name != "옛 자료.zip" {
		t.Errorf("old = %+v", fs)
	}
	if fs, _ = v.Files(FileFilter{Dir: "백업", Query: "자료"}, 0, 10); fs.Total != 1 {
		t.Errorf("query = %+v", fs)
	}
	if fs, _ = v.Files(FileFilter{MinSize: 60 * mib}, 0, 10); fs.Total != 1 {
		t.Errorf("min size = %+v", fs)
	}
	m, _ := v.Map("", nil)
	if m.Size != tr.Dirs[0].Size || m.Children[0].Path != "/srv/disk/미디어" || m.Children[0].Children[0].Children[0].Name != "가.mkv" {
		t.Errorf("map = %+v", m)
	}
	var sum func(n api.DiskUsageNode)
	sum = func(n api.DiskUsageNode) {
		total := int64(0)
		for _, k := range n.Children {
			total += k.Size
			sum(k)
		}
		if total > n.Size {
			t.Errorf("%s: 하위 합 %d > %d", n.Name, total, n.Size)
		}
	}
	sum(m)
	uid := uint32(0)
	if m, _ = v.Map("", &uid); m.Size != tr.Dirs[0].Size {
		t.Errorf("owner map = %d", m.Size)
	}
}

func TestGrowth(t *testing.T) {
	before := build(t, sample())
	s := sample()
	films := s.kids[0].kids[0]
	films.kids = append(films.kids, file("다.mkv", 80*mib))
	s.kids[1].kids = s.kids[1].kids[1:]
	s.kids = append(s.kids, dir("새것", file("x.iso", 20*mib)))
	after := build(t, s)
	v := View{Root: "/srv/disk", Tree: after, Base: before}
	delta, items := v.Growth()
	if want := 70*mib + 4096; delta != want {
		t.Errorf("delta = %d, want %d", delta, want)
	}
	var got []string
	for _, it := range items {
		got = append(got, fmt.Sprintf("%s %s %d", it.Path, it.State, (it.After-it.Before)/mib))
	}
	want := []string{"/srv/disk/미디어/영화  80", "/srv/disk/백업  -30", "/srv/disk/새것 new 20"}
	if !slices.Equal(got, want) {
		t.Errorf("growth = %q", got)
	}
	_, items = View{Root: "/srv/disk", Tree: before, Base: after}.Growth()
	if i := slices.IndexFunc(items, func(i api.DiskUsageGrowthItem) bool { return i.State == "gone" }); i < 0 || items[i].Path != "/srv/disk/새것" {
		t.Errorf("gone = %+v", items)
	}
	c, _ := v.Children("", BySize, 0, 10)
	if c.Items[0].Delta == nil || *c.Items[0].Delta != 80*mib {
		t.Errorf("delta = %+v", c.Items[0])
	}
}

func TestExtOf(t *testing.T) {
	for name, want := range map[string]string{"a.MKV": ".mkv", ".bashrc": "", "log.1": "", "a.": "", "b.tar.gz": ".gz", "x.한글": "",
		"y.0123456789ab": "", "z.mp4": ".mp4", "noext": ""} {
		if got := ExtOf(name); got != want {
			t.Errorf("ExtOf(%q) = %q, want %q", name, got, want)
		}
	}
}

// TestRealNcdu는 이 컴퓨터의 ncdu가 내는 출력을 읽는다(없으면 건너뛴다).
func TestRealNcdu(t *testing.T) {
	bin, err := exec.LookPath("ncdu")
	if err != nil {
		t.Skip("ncdu가 없음")
	}
	root := t.TempDir()
	write := func(rel string, n int) {
		p := filepath.Join(root, rel)
		os.MkdirAll(filepath.Dir(p), 0o755)
		if err := os.WriteFile(p, []byte(strings.Repeat("x", n)), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("a/큰 파일.mkv", 3<<20)
	write("a/줄\n바꿈 \"따옴표\".txt", 10)
	write("b/x\xff.bin", 2<<20)
	write("skip [1]*/secret.bin", 5<<20)
	if err := os.Link(filepath.Join(root, "a/큰 파일.mkv"), filepath.Join(root, "b/link.mkv")); err != nil {
		t.Fatal(err)
	}
	os.Mkdir(filepath.Join(root, "locked"), 0)
	t.Cleanup(func() { os.Chmod(filepath.Join(root, "locked"), 0o755) })
	cmd := exec.Command(bin, "--ignore-config", "-0", "-e", "-o", "-", "--exclude", filepath.Join(root, `skip \[1\]\*`), ".")
	cmd.Dir, cmd.Env = root, []string{}
	out, err := cmd.Output()
	if err != nil {
		t.Fatal(err)
	}
	b := NewBuilder(time.Now().Unix(), nil)
	if err := b.Read(strings.NewReader(string(out)), nil); err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
	tr := b.Finish()
	check(t, tr)
	if len(tr.Links) != 1 || len(tr.Files) != 2 {
		t.Errorf("links = %+v files = %+v", tr.Links, tr.Files)
	}
	bad := slices.ContainsFunc(tr.Files, func(f File) bool { return f.BadName })
	if !bad {
		t.Error("깨진 이름을 알아보지 못함")
	}
	d, ok := tr.Find("skip [1]*")
	if !ok || tr.Dirs[d].Flags&DirSkipped == 0 || tr.Dirs[d].Size != 0 {
		t.Errorf("빼지 않음: %v %+v", ok, tr.Dirs)
	}
	if os.Getuid() != 0 && tr.Unreadable() != 1 {
		t.Errorf("unreadable = %d", tr.Unreadable())
	}
}
