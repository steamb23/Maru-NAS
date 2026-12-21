package diskusage

import (
	"bufio"
	"cmp"
	"compress/gzip"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"maru/backend/internal/api"
)

// 결과 파일. 스캔 하나가 파일 하나다: <상태 디렉터리>/disk-usage/<id>.gz
//
// gzip으로 묶은 JSON 두 줄이다. 첫 줄은 Meta(목록을 만들 때 이것만 읽는다), 둘째 줄은 집계를 열(column)로 나눈
// columns다. 열로 두면 같은 종류의 값이 모여 잘 줄고 빨리 읽힌다.

// storeVersion은 결과 파일 형식의 버전이다. 모르는 버전은 읽지 않고 그대로 둔다.
const storeVersion = 1

const (
	// KeepDone은 대상·스캔 방식마다 남기는 끝난 기록 수다. 중지되거나 중단된 기록은 마지막 하나만 둔다.
	KeepDone = 12
	// cacheTrees는 메모리에 올려 두는 결과 수, cacheIdle은 쓰지 않을 때 내리는 시간이다.
	cacheTrees = 2
	cacheIdle  = 10 * time.Minute
	// maxRemovedPaths는 기록에 남기는, 결과에서 뺀 경로의 최대 수다. 넘으면 수와 크기만 센다.
	maxRemovedPaths = 1000
)

var (
	// ErrNotFound는 그 기록이 없다는 뜻이다.
	ErrNotFound = errors.New("disk usage record not found")
	// ErrStale은 고치는 사이 기록이 바뀌거나 지워졌다는 뜻이다.
	ErrStale = errors.New("disk usage record changed")

	idPattern = regexp.MustCompile(`^[0-9a-f]{16}$`)
)

// ValidID는 기록·스캔 id 형식이 맞는지다.
func ValidID(id string) bool { return idPattern.MatchString(id) }

// NewID는 새 기록·스캔 id다.
func NewID() string {
	b := make([]byte, 8)
	rand.Read(b)
	return hex.EncodeToString(b)
}

// Removed는 스캔한 뒤 이 대시보드에서 지우거나 옮겨 결과에서 뺀 항목이다.
type Removed struct {
	Path   string `json:"path"`
	Action string `json:"action"`
	Size   int64  `json:"size"`
	At     int64  `json:"at"`
}

// Meta는 기록의 요약이다. 시각은 Unix 초다.
type Meta struct {
	Version int    `json:"version"`
	ID      string `json:"id"`
	// Target은 대상의 절대 경로, Name과 Kind는 스캔할 때의 이름과 종류다.
	Target     string `json:"target"`
	Name       string `json:"name"`
	Kind       string `json:"kind"`
	Mode       string `json:"mode"`
	User       string `json:"user"`
	State      string `json:"state"`
	Started    int64  `json:"started"`
	Finished   int64  `json:"finished"`
	Size       int64  `json:"size"`
	Files      int64  `json:"files"`
	Dirs       int64  `json:"dirs"`
	Unreadable int    `json:"unreadable"`
	// Used는 스캔이 끝났을 때 디스크의 사용량이다(모르면 0).
	Used    int64                 `json:"used"`
	Rescans []api.DiskUsageRescan `json:"rescans,omitempty"`
	Removed []Removed             `json:"removed,omitempty"`
	// Changed는 결과에서 뺀 항목 수, Trashed는 그 가운데 휴지통으로 옮긴 크기다.
	Changed int   `json:"changed,omitempty"`
	Trashed int64 `json:"trashed,omitempty"`

	// Stored는 파일 크기다. 파일에는 넣지 않는다.
	Stored int64 `json:"-"`
}

// summarize는 집계의 합계를 요약에 옮긴다.
func (m *Meta) summarize(t *Tree) {
	m.Size, m.Files, m.Dirs, m.Unreadable = t.Dirs[0].Size, t.Dirs[0].Files, t.Dirs[0].Dirs, t.Unreadable()
}

// Record는 API에 주는 모양이다.
func (m Meta) Record() api.DiskUsageRecord {
	return api.DiskUsageRecord{ID: m.ID, Target: m.Target, Name: m.Name, Kind: m.Kind, Mode: m.Mode, User: m.User, State: m.State,
		At: ms(m.Started), Seconds: max(m.Finished-m.Started, 0), Size: m.Size, Files: m.Files, Dirs: m.Dirs, Unreadable: m.Unreadable,
		Used: m.Used, Stored: m.Stored, Rescans: m.Rescans, Changed: m.Changed, Trashed: m.Trashed}
}

// columns는 Tree를 열로 나눈 저장 형식이다.
type columns struct {
	At   int64    `json:"at"`
	Exts []string `json:"exts"`

	DirParent []int32  `json:"dirParent"`
	DirName   []string `json:"dirName"`
	DirUID    []uint32 `json:"dirUid"`
	DirFlags  []int    `json:"dirFlags"`
	DirOwn    []int64  `json:"dirOwn"`
	DirFolded []int64  `json:"dirFolded"`
	DirMTime  []int64  `json:"dirMtime"`

	FileDir   []int32  `json:"fileDir"`
	FileName  []string `json:"fileName"`
	FileUID   []uint32 `json:"fileUid"`
	FileSize  []int64  `json:"fileSize"`
	FileMTime []int64  `json:"fileMtime"`
	// FileBad는 이름이 깨진 파일의 번호다.
	FileBad []int32 `json:"fileBad"`

	CellDir  []int32  `json:"cellDir"`
	CellExt  []int32  `json:"cellExt"`
	CellUID  []uint32 `json:"cellUid"`
	CellAge  []int    `json:"cellAge"`
	CellN    []int64  `json:"cellN"`
	CellSize []int64  `json:"cellSize"`

	LinkDomain []int32  `json:"linkDomain"`
	LinkDir    []int32  `json:"linkDir"`
	LinkIno    []uint64 `json:"linkIno"`
}

func (t *Tree) columns() columns {
	c := columns{At: t.At, Exts: t.Exts}
	for _, d := range t.Dirs {
		c.DirParent = append(c.DirParent, d.Parent)
		c.DirName = append(c.DirName, d.Name)
		c.DirUID = append(c.DirUID, d.UID)
		c.DirFlags = append(c.DirFlags, int(d.Flags))
		c.DirOwn = append(c.DirOwn, d.Own)
		c.DirFolded = append(c.DirFolded, d.Folded)
		c.DirMTime = append(c.DirMTime, d.MTime)
	}
	for i, f := range t.Files {
		c.FileDir = append(c.FileDir, f.Dir)
		c.FileName = append(c.FileName, f.Name)
		c.FileUID = append(c.FileUID, f.UID)
		c.FileSize = append(c.FileSize, f.Size)
		c.FileMTime = append(c.FileMTime, f.MTime)
		if f.BadName {
			c.FileBad = append(c.FileBad, int32(i))
		}
	}
	for _, x := range t.Cells {
		c.CellDir = append(c.CellDir, x.Dir)
		c.CellExt = append(c.CellExt, x.Ext)
		c.CellUID = append(c.CellUID, x.UID)
		c.CellAge = append(c.CellAge, int(x.Age))
		c.CellN = append(c.CellN, x.N)
		c.CellSize = append(c.CellSize, x.Size)
	}
	for _, l := range t.Links {
		c.LinkDomain = append(c.LinkDomain, l.Domain)
		c.LinkDir = append(c.LinkDir, l.Dir)
		c.LinkIno = append(c.LinkIno, l.Ino)
	}
	return c
}

// tree는 열을 Tree로 되돌린다. 번호와 길이를 검사해 손상된 파일이 조회 중에 멈추게 하지 않는다.
func (c columns) tree() (*Tree, error) {
	bad := errors.New("inconsistent columns")
	n, m, k, l := len(c.DirParent), len(c.FileDir), len(c.CellDir), len(c.LinkDir)
	if n == 0 || len(c.DirName) != n || len(c.DirUID) != n || len(c.DirFlags) != n || len(c.DirOwn) != n || len(c.DirFolded) != n ||
		len(c.DirMTime) != n || len(c.FileName) != m || len(c.FileUID) != m || len(c.FileSize) != m || len(c.FileMTime) != m ||
		len(c.CellExt) != k || len(c.CellUID) != k || len(c.CellAge) != k || len(c.CellN) != k || len(c.CellSize) != k ||
		len(c.LinkDomain) != l || len(c.LinkIno) != l || len(c.Exts) == 0 {
		return nil, bad
	}
	dir := func(d int32) bool { return d >= 0 && int(d) < n }
	t := &Tree{At: c.At, Exts: c.Exts, Dirs: make([]Dir, n), Files: make([]File, m), Cells: make([]Cell, k), Links: make([]Link, l)}
	for i := range n {
		p := c.DirParent[i]
		if i == 0 && p != -1 || i > 0 && (p < 0 || int(p) >= i) {
			return nil, bad
		}
		t.Dirs[i] = Dir{Parent: p, Name: c.DirName[i], UID: c.DirUID[i], Flags: uint8(c.DirFlags[i]), Own: c.DirOwn[i], Folded: c.DirFolded[i], MTime: c.DirMTime[i]}
	}
	for i := range m {
		if !dir(c.FileDir[i]) {
			return nil, bad
		}
		t.Files[i] = File{Dir: c.FileDir[i], Name: c.FileName[i], UID: c.FileUID[i], Size: c.FileSize[i], MTime: c.FileMTime[i]}
	}
	for _, i := range c.FileBad {
		if i < 0 || int(i) >= m {
			return nil, bad
		}
		t.Files[i].BadName = true
	}
	for i := range k {
		if !dir(c.CellDir[i]) || c.CellExt[i] < 0 || int(c.CellExt[i]) >= len(c.Exts) || c.CellAge[i] < 0 || c.CellAge[i] >= AgeBuckets {
			return nil, bad
		}
		t.Cells[i] = Cell{Dir: c.CellDir[i], Ext: c.CellExt[i], UID: c.CellUID[i], Age: uint8(c.CellAge[i]), N: c.CellN[i], Size: c.CellSize[i]}
	}
	for i := range l {
		if !dir(c.LinkDir[i]) || !dir(c.LinkDomain[i]) {
			return nil, bad
		}
		t.Links[i] = Link{Domain: c.LinkDomain[i], Dir: c.LinkDir[i], Ino: c.LinkIno[i]}
	}
	t.sum()
	return t, nil
}

// Store는 스캔 기록 저장소다. 같은 디렉터리를 쓰는 프로세스는 하나다. 여러 고루틴에서 함께 써도 된다.
type Store struct {
	// Now는 현재 시각이다(테스트에서 바꾼다).
	Now func() time.Time

	dir string
	// mu는 아래 값을, io는 파일 쓰기(고치기)를 지킨다. 큰 결과를 쓰는 동안 목록 조회가 기다리지 않게 나눈다.
	mu    sync.Mutex
	io    sync.Mutex
	metas map[string]Meta
	cache map[string]*cached
	timer *time.Timer
	// locked는 폴더를 다시 스캔하는 중이라 지울 수 없는 기록이다.
	locked map[string]bool
}

type cached struct {
	tree *Tree
	used time.Time
}

// OpenStore는 dir 아래의 기록을 연다. dir이 비면 메모리에만 둔다. 읽을 수 없는 파일은 건너뛰고 그대로 둔다.
func OpenStore(dir string) *Store {
	s := &Store{Now: time.Now, dir: dir, metas: map[string]Meta{}, cache: map[string]*cached{}, locked: map[string]bool{}}
	if dir == "" {
		return s
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		if !errors.Is(err, fs.ErrNotExist) {
			log.Printf("disk usage: read records: %v", err)
		}
		return s
	}
	for _, e := range entries {
		id, ok := strings.CutSuffix(e.Name(), ".gz")
		if !ok || !ValidID(id) {
			// 쓰다 만 임시 파일은 지운다. 그 밖의 모르는 파일은 건드리지 않는다.
			if strings.HasPrefix(e.Name(), ".tmp-") {
				os.Remove(filepath.Join(dir, e.Name()))
			}
			continue
		}
		m, _, err := s.read(id, false)
		if err != nil {
			log.Printf("disk usage: record %s is not readable: %v", id, err)
			continue
		}
		s.metas[id] = m
	}
	return s
}

// path는 기록 파일의 경로다. id는 요청에서 온 값일 수 있으므로, 부르는 쪽이 목록에서 확인했더라도 형식을 다시 검사한다.
func (s *Store) path(id string) (string, error) {
	if !ValidID(id) {
		return "", fmt.Errorf("invalid record id %q", id)
	}
	return filepath.Join(s.dir, id+".gz"), nil
}

// read는 기록 파일을 읽는다. full이 아니면 요약만 읽는다.
func (s *Store) read(id string, full bool) (Meta, *Tree, error) {
	path, err := s.path(id)
	if err != nil {
		return Meta{}, nil, err
	}
	f, err := os.Open(path)
	if err != nil {
		return Meta{}, nil, err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return Meta{}, nil, err
	}
	zr, err := gzip.NewReader(bufio.NewReaderSize(f, 64<<10))
	if err != nil {
		return Meta{}, nil, err
	}
	dec := json.NewDecoder(zr)
	var m Meta
	if err := dec.Decode(&m); err != nil {
		return Meta{}, nil, err
	}
	if m.Version != storeVersion {
		return Meta{}, nil, fmt.Errorf("unknown version %d", m.Version)
	}
	if m.ID != id {
		return Meta{}, nil, errors.New("id does not match the file name")
	}
	m.Stored = st.Size()
	if !full {
		return m, nil, nil
	}
	var c columns
	if err := dec.Decode(&c); err != nil {
		return m, nil, err
	}
	t, err := c.tree()
	return m, t, err
}

// write는 기록을 쓰고 파일 크기를 채운 요약을 돌려준다. 다 쓴 뒤 이름을 바꾸므로 중간에 멈춰도 이전 파일이 남는다.
func (s *Store) write(m Meta, t *Tree) (Meta, error) {
	m.Version = storeVersion
	if s.dir == "" {
		return m, nil
	}
	path, err := s.path(m.ID)
	if err != nil {
		return m, err
	}
	if err := os.MkdirAll(s.dir, 0o700); err != nil {
		return m, err
	}
	f, err := os.CreateTemp(s.dir, ".tmp-*")
	if err != nil {
		return m, err
	}
	ok := false
	defer func() {
		if !ok {
			f.Close()
			os.Remove(f.Name())
		}
	}()
	bw := bufio.NewWriterSize(f, 256<<10)
	zw, _ := gzip.NewWriterLevel(bw, gzip.BestSpeed)
	enc := json.NewEncoder(zw)
	if err := errors.Join(enc.Encode(m), enc.Encode(t.columns()), zw.Close(), bw.Flush(), f.Sync()); err != nil {
		return m, err
	}
	st, err := f.Stat()
	if err != nil {
		return m, err
	}
	m.Stored = st.Size()
	if err := errors.Join(f.Close(), os.Rename(f.Name(), path)); err != nil {
		return m, err
	}
	ok = true
	return m, nil
}

// series는 함께 세는 기록의 묶음이다(대상과 방식, 내 권한 스캔은 사용자도).
func (m Meta) series() string {
	if m.Mode == api.DiskUsageOwn {
		return m.Mode + "\x00" + m.Target + "\x00" + m.User
	}
	return m.Mode + "\x00" + m.Target
}

// Save는 새 기록을 저장하고 상한을 넘은 오래된 기록을 지운다.
func (s *Store) Save(m Meta, t *Tree) (Meta, error) {
	m.summarize(t)
	m, err := s.write(m, t)
	if err != nil {
		return m, err
	}
	s.mu.Lock()
	s.metas[m.ID] = m
	s.put(m.ID, t)
	var drop []string
	done, partial := 0, 0
	for _, o := range s.listLocked() {
		if o.series() != m.series() {
			continue
		}
		if o.State == api.DiskUsageDone {
			done++
			if done <= KeepDone {
				continue
			}
		} else if partial++; partial <= 1 && done == 0 {
			// 끝까지 마친 더 새로운 기록이 있으면 일부만 센 기록은 쓸모가 없다.
			continue
		}
		if !s.locked[o.ID] {
			drop = append(drop, o.ID)
		}
	}
	s.mu.Unlock()
	s.Delete(drop)
	return m, nil
}

// List는 모든 기록의 요약이다(최근에 시작한 것부터).
func (s *Store) List() []Meta {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.listLocked()
}

func (s *Store) listLocked() []Meta {
	out := make([]Meta, 0, len(s.metas))
	for _, m := range s.metas {
		out = append(out, m)
	}
	slices.SortFunc(out, func(a, b Meta) int { return cmp.Or(cmp.Compare(b.Started, a.Started), strings.Compare(b.ID, a.ID)) })
	return out
}

// Get은 기록의 요약이다.
func (s *Store) Get(id string) (Meta, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	m, ok := s.metas[id]
	if !ok {
		return Meta{}, ErrNotFound
	}
	return m, nil
}

// Load는 기록의 집계를 읽는다. 최근에 읽은 것은 메모리에 둔다.
func (s *Store) Load(id string) (Meta, *Tree, error) {
	s.mu.Lock()
	m, ok := s.metas[id]
	if !ok {
		s.mu.Unlock()
		return Meta{}, nil, ErrNotFound
	}
	if c := s.cache[id]; c != nil {
		c.used = s.Now()
		s.mu.Unlock()
		return m, c.tree, nil
	}
	s.mu.Unlock()
	// 같은 결과를 동시에 여러 번 읽지 않게 파일 잠금을 쓴다.
	s.io.Lock()
	defer s.io.Unlock()
	s.mu.Lock()
	if c := s.cache[id]; c != nil {
		m = s.metas[id]
		s.mu.Unlock()
		return m, c.tree, nil
	}
	s.mu.Unlock()
	m, t, err := s.read(id, true)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return Meta{}, nil, ErrNotFound
		}
		return Meta{}, nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.metas[id]; !ok {
		return Meta{}, nil, ErrNotFound
	}
	s.put(id, t)
	return m, t, nil
}

// put은 집계를 메모리에 두고 오래 쓰지 않은 것을 내린다. 파일이 없으면(dir이 비면) 내리지 않는다.
func (s *Store) put(id string, t *Tree) {
	s.cache[id] = &cached{tree: t, used: s.Now()}
	if s.dir == "" {
		return
	}
	for len(s.cache) > cacheTrees {
		old := ""
		for k, c := range s.cache {
			if k != id && (old == "" || c.used.Before(s.cache[old].used)) {
				old = k
			}
		}
		delete(s.cache, old)
	}
	if s.timer == nil {
		s.timer = time.AfterFunc(cacheIdle, s.sweep)
	}
}

func (s *Store) sweep() {
	s.mu.Lock()
	defer s.mu.Unlock()
	for k, c := range s.cache {
		if s.Now().Sub(c.used) >= cacheIdle {
			delete(s.cache, k)
		}
	}
	s.timer = nil
	if len(s.cache) > 0 {
		s.timer = time.AfterFunc(cacheIdle/5, s.sweep)
	}
}

// Update는 기록의 집계를 고쳐 다시 저장한다. fn은 새 집계와 고친 요약을 돌려주며 원래 집계를 바꾸지 않는다. 저장하지
// 못하면 원래 기록이 남는다.
func (s *Store) Update(id string, fn func(Meta, *Tree) (Meta, *Tree, error)) (Meta, error) {
	for {
		m, t, err := s.Load(id)
		if err != nil {
			return Meta{}, err
		}
		next, nt, err := fn(m, t)
		if err != nil {
			return Meta{}, err
		}
		if nt == t {
			return m, nil
		}
		saved, retry, err := s.replace(id, t, next, nt)
		if !retry {
			return saved, err
		}
	}
}

// replace는 집계가 아직 was일 때만 바꾼다. 그 사이 다른 요청이 고쳤으면 retry다.
func (s *Store) replace(id string, was *Tree, m Meta, t *Tree) (saved Meta, retry bool, err error) {
	s.io.Lock()
	defer s.io.Unlock()
	s.mu.Lock()
	c, ok := s.cache[id], s.metas[id].ID != ""
	s.mu.Unlock()
	if !ok {
		return Meta{}, false, ErrNotFound
	}
	if c == nil || c.tree != was {
		return Meta{}, true, nil
	}
	before := m.Size
	m.summarize(t)
	if m.Used > 0 {
		// 결과에서 빠지거나 늘어난 만큼 사용량도 옮긴다. 집계되지 않은 크기(Used-Size)는 스캔한 때의 값으로 둔다.
		m.Used = max(0, m.Used+m.Size-before)
	}
	if m, err = s.write(m, t); err != nil {
		return Meta{}, false, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.metas[id].ID == "" {
		// 쓰는 사이 지워졌다.
		s.remove(id)
		return Meta{}, false, ErrNotFound
	}
	s.metas[id] = m
	s.put(id, t)
	return m, false, nil
}

// MarkRemoved는 절대 경로 paths를 결과에서 빼고 기록에 남긴다.
func (s *Store) MarkRemoved(id string, paths []string, action string) (Meta, error) {
	return s.Update(id, func(m Meta, t *Tree) (Meta, *Tree, error) {
		now := s.Now().Unix()
		m.Removed = slices.Clone(m.Removed)
		for _, p := range paths {
			rel, ok := Rel(m.Target, p)
			if !ok || rel == "" {
				continue
			}
			next, size := t.Without([]string{rel})
			if next == t {
				continue
			}
			t = next
			m.Changed++
			if action == "trash" {
				m.Trashed += size
			}
			if len(m.Removed) < maxRemovedPaths {
				m.Removed = append(m.Removed, Removed{Path: p, Action: action, Size: size, At: now})
			}
		}
		return m, t, nil
	})
}

// ReplaceDir는 폴더 dir(절대 경로)을 다시 스캔한 sub로 바꾼다. sub가 nil이면 폴더가 없어진 것이므로 결과에서 뺀다.
// 그 폴더 안의 결과 보정 기록은 지운다.
func (s *Store) ReplaceDir(id, dir string, sub *Tree) (Meta, error) {
	return s.Update(id, func(m Meta, t *Tree) (Meta, *Tree, error) {
		rel, ok := Rel(m.Target, dir)
		at, found := t.Find(rel)
		if !ok || rel == "" || !found {
			return m, t, ErrStale
		}
		if sub == nil {
			t, _ = t.Without([]string{rel})
		} else {
			t = t.Replace(at, sub)
		}
		inside := func(p string) bool { _, ok := Rel(dir, p); return ok }
		var kept []Removed
		for _, r := range m.Removed {
			if inside(r.Path) {
				m.Changed--
				if r.Action == "trash" {
					m.Trashed -= r.Size
				}
				continue
			}
			kept = append(kept, r)
		}
		m.Removed = kept
		var rescans []api.DiskUsageRescan
		for _, r := range m.Rescans {
			if !inside(r.Path) {
				rescans = append(rescans, r)
			}
		}
		m.Rescans = append(rescans, api.DiskUsageRescan{Path: dir, At: ms(s.Now().Unix())})
		return m, t, nil
	})
}

// Lock은 폴더를 다시 스캔하는 동안 기록을 지우지 못하게 한다. 이미 잠겼거나 없으면 false다.
func (s *Store) Lock(id string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.metas[id].ID == "" || s.locked[id] {
		return false
	}
	s.locked[id] = true
	return true
}

// Unlock은 Lock을 푼다.
func (s *Store) Unlock(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.locked, id)
}

// Locked는 ids 가운데 다시 스캔하는 중인 기록이 있는지다.
func (s *Store) Locked(ids []string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.ContainsFunc(ids, func(id string) bool { return s.locked[id] })
}

// Delete는 기록을 지우고 지운 수를 돌려준다. 없는 기록은 건너뛴다.
func (s *Store) Delete(ids []string) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	n := 0
	for _, id := range ids {
		if s.metas[id].ID == "" {
			continue
		}
		s.remove(id)
		n++
	}
	return n
}

func (s *Store) remove(id string) {
	delete(s.metas, id)
	delete(s.cache, id)
	if s.dir == "" {
		return
	}
	path, err := s.path(id)
	if err == nil {
		err = os.Remove(path)
	}
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		log.Printf("disk usage: delete record %s: %v", id, err)
	}
}
