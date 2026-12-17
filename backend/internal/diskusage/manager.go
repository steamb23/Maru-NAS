package diskusage

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"maru/backend/internal/api"
	"maru/backend/internal/auth"
	"maru/backend/internal/helper/proto"
	"maru/backend/internal/notify"
)

// 진행 중인 스캔. internal/jobs는 OMV 세션으로 도는 작업 하나만 다루므로 쓰지 않는다(스캔이 시스템 업데이트를 막게 된다).
// 스캔은 시작한 요청·세션과 상관없이 끝까지 돌고, 사용자가 중지하거나 보안 정책이 바뀌거나 maru가 끝나면 멈춘다.

const (
	// maxScans는 동시에 도는 스캔 수, maxUserScans는 사용자 하나의 스캔 수다. 도우미와 스캔 서비스의 한도는 끊긴 스캔이
	// 끝나기 전에 새 스캔이 붙을 수 있게 이보다 크게 둔다(helper/daemon의 maxScans, maru-scan.socket의 MaxConnections).
	maxScans     = 8
	maxUserScans = 6
	// keepFinished는 끝난 스캔의 상태를 화면이 읽을 수 있게 두는 시간이다.
	keepFinished = 10 * time.Minute
	// reportEvery는 진행 상황을 갱신하는 간격이다.
	reportEvery = 300 * time.Millisecond
	// closeWait는 끝낼 때 진행 중인 스캔이 그때까지의 집계를 남기도록 기다리는 시간이다.
	closeWait = 3 * time.Second
	// maxNotices는 사용자마다 두는 결과 알림 수, noticeAge는 두는 기간이다.
	maxNotices = 8
	noticeAge  = 30 * 24 * time.Hour
	// NoticePrefix는 스캔 결과 알림의 id 앞부분이다.
	NoticePrefix = "scan-"
)

// 스캔이 중단된 이유(DiskUsageScan.Code). 도우미가 준 코드는 그대로 쓴다.
const (
	// CodeSecurity는 보안 정책이 올라가 시작한 세션이 조건을 채우지 못했다는 뜻이다.
	CodeSecurity = "security_required"
	// CodeClosed는 maru가 다시 시작했다는 뜻이다.
	CodeClosed = "restarted"
	// CodeIncomplete는 출력이 중간에 끊겼거나 형식이 다르다는 뜻이다(도우미 다시 시작 등).
	CodeIncomplete = "incomplete"
	// CodeSaveFailed는 결과를 저장하지 못했다는 뜻이다.
	CodeSaveFailed = "save_failed"
)

// ErrBusy는 같은 결과를 만드는 스캔(conflicts)이 이미 돌고 있다는 뜻이다.
var ErrBusy = errors.New("a disk usage scan of this target is already running")

// ErrLimit은 동시에 실행할 수 있는 스캔 수를 넘었거나 maru가 끝나는 중이라는 뜻이다.
var ErrLimit = errors.New("too many disk usage scans are running")

// StartRequest는 스캔 하나다.
type StartRequest struct {
	Target, Name, Kind, Mode string
	User                     string
	// Session은 시작한 대시보드 세션, Assurance는 시작할 때 그 세션의 보증 수준이다. 보안 정책을 올렸을 때 멈출지 정하는
	// 데만 쓴다.
	Session   string
	Assurance auth.Assurance
	// Disk는 로그에 남기는 디스크 이름(마운트 지점)이다.
	Disk string
	// Result와 Dir이 있으면 그 기록의 폴더 하나만 다시 스캔한다. 부르는 쪽이 기록을 볼 수 있는지 확인한다.
	Result, Dir string
	// Gone이면 그 폴더가 없을 때 오류 대신 결과에서 뺀다.
	Gone bool
	// Basis는 진행률의 기준 크기다. 모르면 0이고, 폴더 하나를 다시 스캔하면 그 폴더의 원래 크기를 대신 쓴다.
	Basis int64
	// Open은 ncdu 출력을 연다. 시작하기 전의 실패(권한 상승 필요 등)는 Start의 오류가 된다. 끝까지 왔을 때만 io.EOF를
	// 내야 한다(helper/client.Scan).
	Open func(context.Context) (io.ReadCloser, error)
	// Used는 끝났을 때 디스크의 사용량을 읽는다. 없으면 부르지 않는다.
	Used func() int64
}

// Manager는 스캔을 실행하고 기록을 남긴다.
type Manager struct {
	Store *Store
	// Now는 현재 시각이다(테스트에서 바꾼다).
	Now func() time.Time

	mu      sync.Mutex
	scans   map[string]*scan
	notices []notice
	closed  bool
	wg      sync.WaitGroup
}

type scan struct {
	req    StartRequest
	cancel context.CancelFunc
	// 아래는 Manager.mu가 지킨다.
	view  api.DiskUsageScan
	start time.Time
	ended time.Time
	// stop은 멈춘 이유다(view.State, view.Code). 비면 멈추라고 하지 않았다.
	stopState, stopCode string
}

// notice는 스캔 하나의 결과 알림이다(시작한 사용자만 본다).
type notice struct {
	ID   string `json:"id"`
	User string `json:"user"`
	Name string `json:"name"`
	// Kind는 대상의 종류다. 시스템 디스크와 홈은 이름 대신 화면 문구로 보인다.
	Kind  string `json:"kind,omitempty"`
	State string `json:"state"`
	At    int64  `json:"at"`
}

// NewManager는 store에 결과를 남기는 Manager다.
func NewManager(store *Store) *Manager {
	m := &Manager{Store: store, Now: time.Now, scans: map[string]*scan{}}
	m.notices = store.loadNotices()
	return m
}

// Start는 스캔을 시작하고 그 상태를 돌려준다. ctx는 출력을 열 때까지만 쓴다.
func (m *Manager) Start(ctx context.Context, req StartRequest) (api.DiskUsageScan, error) {
	var tree *Tree
	var at int32
	if req.Result != "" {
		_, t, err := m.Store.Load(req.Result)
		if err != nil {
			return api.DiskUsageScan{}, err
		}
		rel, ok := Rel(req.Target, req.Dir)
		if at, ok = t.Find(rel); !ok || at == 0 {
			return api.DiskUsageScan{}, ErrNotFound
		}
		tree = t
	}

	run, cancel := context.WithCancel(context.Background())
	s := &scan{req: req, cancel: cancel, start: m.Now()}
	s.view = api.DiskUsageScan{ID: NewID(), Target: req.Target, Name: req.Name, Mode: req.Mode, User: req.User, Result: req.Result, Dir: req.Dir,
		State: api.DiskUsageRunning, At: ms(s.start.Unix()), Used: req.Basis}
	if tree != nil {
		s.view.Used = tree.Dirs[at].Size
	}
	if err := m.reserve(s); err != nil {
		cancel()
		return api.DiskUsageScan{}, err
	}
	locked := false
	fail := func(err error) (api.DiskUsageScan, error) {
		cancel()
		if locked {
			m.Store.Unlock(req.Result)
		}
		m.mu.Lock()
		delete(m.scans, s.view.ID)
		m.mu.Unlock()
		m.wg.Done()
		return api.DiskUsageScan{}, err
	}
	if tree != nil {
		if locked = m.Store.Lock(req.Result); !locked {
			return fail(ErrBusy)
		}
	}
	// 요청이 끊기면 여는 것도 그만둔다. 연 뒤로는 요청과 상관없이 돈다.
	stop := context.AfterFunc(ctx, cancel)
	r, err := req.Open(run)
	if !stop() && err == nil {
		r.Close()
		err = ctx.Err()
	}
	if err != nil {
		if tree != nil && req.Gone && proto.CodeOf(err) == proto.CodeNotFound {
			if _, err = m.Store.ReplaceDir(req.Result, req.Dir, nil); err == nil {
				v := s.view
				v.State, v.Saved = api.DiskUsageDone, req.Result
				_, _ = fail(nil)
				return v, nil
			}
		}
		return fail(err)
	}
	log.Printf("disk usage: scan started: user=%q mode=%s disk=%q folder=%v", req.User, req.Mode, req.Disk, tree != nil)
	var b *Builder
	if tree != nil {
		b = NewBuilder(tree.At, tree.SeenOutside(at))
	} else {
		b = NewBuilder(s.start.Unix(), nil)
	}
	go func() {
		defer m.wg.Done()
		defer cancel()
		m.run(s, b, r)
		if locked {
			m.Store.Unlock(req.Result)
		}
	}()
	m.mu.Lock()
	defer m.mu.Unlock()
	return s.view, nil
}

// conflicts는 a와 b가 같은 기록(대상과 방식, 내 권한이면 사용자도)을 만들거나 같은 사용자가 같은 대상을 두 번 훑는지다.
// 같은 디스크의 다른 대상은 함께 스캔할 수 있다.
func conflicts(a, b StartRequest) bool {
	return a.Target == b.Target && (a.User == b.User || a.Mode == api.DiskUsageFull && b.Mode == api.DiskUsageFull)
}

// reserve는 겹치는 스캔과 동시 실행 수를 확인하고 자리를 잡는다.
func (m *Manager) reserve(s *scan) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.pruneLocked()
	running, mine := 0, 0
	for _, o := range m.scans {
		if o.view.State != api.DiskUsageRunning {
			continue
		}
		if conflicts(o.req, s.req) {
			return ErrBusy
		}
		running++
		if o.req.User == s.req.User {
			mine++
		}
	}
	if m.closed || running >= maxScans || mine >= maxUserScans {
		return ErrLimit
	}
	m.scans[s.view.ID] = s
	m.wg.Add(1)
	return nil
}

func (m *Manager) pruneLocked() {
	for id, s := range m.scans {
		if s.view.State != api.DiskUsageRunning && m.Now().Sub(s.ended) > keepFinished {
			delete(m.scans, id)
		}
	}
}

// run은 출력을 끝까지 읽어 결과를 남긴다.
func (m *Manager) run(s *scan, b *Builder, r io.ReadCloser) {
	var last time.Time
	report := func(p Progress) {
		if now := time.Now(); now.Sub(last) >= reportEvery {
			last = now
			m.mu.Lock()
			s.view.Size, s.view.Files, s.view.Dirs = p.Size, p.Files, p.Dirs
			s.view.Current = p.Current
			m.mu.Unlock()
		}
	}
	err := b.Read(r, report)
	if err == nil {
		// JSON이 닫혀도 ncdu가 성공으로 끝났다는 마지막 응답까지 와야 온전한 결과다.
		_, err = io.Copy(io.Discard, r)
	}
	r.Close()

	state, code := api.DiskUsageDone, ""
	if err != nil {
		m.mu.Lock()
		state, code = s.stopState, s.stopCode
		m.mu.Unlock()
		if state == "" {
			state, code = api.DiskUsageInterrupted, proto.CodeOf(err)
			if code == "" {
				code = CodeIncomplete
				log.Printf("disk usage: scan ended early: %v", err)
			}
		}
	}
	saved := ""
	switch {
	case s.req.Result != "":
		// 폴더 하나는 끝까지 스캔했을 때만 바꾼다. 아니면 원래 결과가 남는다.
		if state == api.DiskUsageDone {
			if _, err := m.Store.ReplaceDir(s.req.Result, s.req.Dir, b.Finish()); err != nil {
				log.Printf("disk usage: update record: %v", err)
				state, code = api.DiskUsageInterrupted, CodeSaveFailed
			} else {
				saved = s.req.Result
			}
		}
	case b.Started():
		meta := Meta{ID: s.view.ID, Target: s.req.Target, Name: s.req.Name, Kind: s.req.Kind, Mode: s.req.Mode, User: s.req.User, State: state,
			Started: s.start.Unix(), Finished: m.Now().Unix()}
		if s.req.Used != nil {
			meta.Used = s.req.Used()
		}
		if meta, err = m.Store.Save(meta, b.Finish()); err != nil {
			log.Printf("disk usage: save record: %v", err)
			state, code = api.DiskUsageInterrupted, CodeSaveFailed
			break
		}
		saved = meta.ID
		m.mu.Lock()
		s.view.Size, s.view.Files, s.view.Dirs = meta.Size, meta.Files, meta.Dirs
		m.mu.Unlock()
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	s.view.State, s.view.Code, s.view.Saved, s.view.Current = state, code, saved, ""
	s.ended = m.Now()
	s.view.Seconds = int64(s.ended.Sub(s.start) / time.Second)
	log.Printf("disk usage: scan ended: user=%q mode=%s disk=%q state=%s code=%s seconds=%d", s.req.User, s.req.Mode, s.req.Disk, state, code, s.view.Seconds)
	// 사용자가 직접 멈춘 것과 폴더 하나는 알리지 않는다(화면에서 바로 보인다).
	if s.req.Result == "" && state != api.DiskUsageStopped {
		m.addNoticeLocked(notice{ID: s.view.ID, User: s.req.User, Name: s.req.Name, Kind: s.req.Kind, State: state, At: s.ended.Unix()})
	}
}

// Scan은 스캔 하나의 상태다.
func (m *Manager) Scan(id string) (api.DiskUsageScan, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	s, ok := m.scans[id]
	if !ok {
		return api.DiskUsageScan{}, false
	}
	return m.viewLocked(s), true
}

func (m *Manager) viewLocked(s *scan) api.DiskUsageScan {
	v := s.view
	if v.State == api.DiskUsageRunning {
		v.Seconds = int64(m.Now().Sub(s.start) / time.Second)
	}
	return v
}

// Running은 진행 중인 스캔이다(먼저 시작한 것부터).
func (m *Manager) Running() []api.DiskUsageScan {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := []api.DiskUsageScan{}
	for _, s := range m.scans {
		if s.view.State == api.DiskUsageRunning {
			out = append(out, m.viewLocked(s))
		}
	}
	slices.SortFunc(out, func(a, b api.DiskUsageScan) int {
		if a.At != b.At {
			return int(a.At - b.At)
		}
		return strings.Compare(a.ID, b.ID)
	})
	return out
}

// Stop은 스캔을 사용자의 요청으로 멈춘다. 그때까지의 집계는 "중지됨"으로 남는다.
func (m *Manager) Stop(id string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	s, ok := m.scans[id]
	if ok {
		s.stopLocked(api.DiskUsageStopped, "")
	}
	return ok
}

func (s *scan) stopLocked(state, code string) {
	if s.view.State == api.DiskUsageRunning && s.stopState == "" {
		s.stopState, s.stopCode = state, code
		s.cancel()
	}
}

// StopWhere는 fn이 고른 스캔을 code로 중단한다(보안 정책이 올라갔을 때 등).
func (m *Manager) StopWhere(code string, fn func(StartRequest) bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, s := range m.scans {
		if fn(s.req) {
			s.stopLocked(api.DiskUsageInterrupted, code)
		}
	}
}

// Close는 스캔을 모두 중단하고 그때까지의 집계를 남길 시간을 준다. 그 뒤로는 시작할 수 없다.
func (m *Manager) Close() {
	m.mu.Lock()
	m.closed = true
	for _, s := range m.scans {
		s.stopLocked(api.DiskUsageInterrupted, CodeClosed)
	}
	m.mu.Unlock()
	done := make(chan struct{})
	go func() { m.wg.Wait(); close(done) }()
	select {
	case <-done:
	case <-time.After(closeWait):
	}
}

// 결과 알림. 작업 결과 알림(internal/jobs)과 같은 모양으로 시작한 사용자에게만 주고 지울 수 있다.

func (m *Manager) addNoticeLocked(n notice) {
	m.notices = append([]notice{n}, m.notices...)
	count := map[string]int{}
	m.notices = slices.DeleteFunc(m.notices, func(n notice) bool {
		count[n.User]++
		return count[n.User] > maxNotices || m.Now().Sub(time.Unix(n.At, 0)) > noticeAge
	})
	m.Store.saveNotices(m.notices)
}

// NoticesFor는 user의 결과 알림이다(최근 것부터).
func (m *Manager) NoticesFor(user string) []api.Notice {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := []api.Notice{}
	for _, n := range m.notices {
		if n.User != user {
			continue
		}
		v := api.Notice{ID: NoticePrefix + n.ID, Code: api.NoticeScanDone, Level: api.NoticeSuccess, Revision: notify.Revision(n.ID, n.State),
			Since: time.Unix(n.At, 0).Format(time.RFC3339), Items: []string{n.Name, n.Kind}, Dismissible: true,
			Action: &api.NoticeAction{Kind: api.NoticeActionApp, App: "disk-usage"}}
		if n.State != api.DiskUsageDone {
			v.Code, v.Level = api.NoticeScanInterrupted, api.NoticeWarning
		}
		if err := notify.Check(v); err != "" {
			log.Printf("disk usage: dropped notice %q: %s", v.ID, err)
			continue
		}
		out = append(out, v)
	}
	return out
}

// Dismiss는 user의 결과 알림 하나를 지운다. 없으면 false다.
func (m *Manager) Dismiss(user, noticeID string) bool {
	return m.dismiss(user, func(n notice) bool { return NoticePrefix+n.ID == noticeID })
}

// NoticeTime은 user의 결과 알림이 생긴 시각이다.
func (m *Manager) NoticeTime(user, noticeID string) (time.Time, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, n := range m.notices {
		if n.User == user && NoticePrefix+n.ID == noticeID {
			return time.Unix(n.At, 0), true
		}
	}
	return time.Time{}, false
}

// DismissUntil은 user의 결과 알림 가운데 t까지 생긴 것을 모두 지운다.
func (m *Manager) DismissUntil(user string, t time.Time) {
	m.dismiss(user, func(n notice) bool { return n.At <= t.Unix() })
}

func (m *Manager) dismiss(user string, match func(notice) bool) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	before := len(m.notices)
	m.notices = slices.DeleteFunc(slices.Clone(m.notices), func(n notice) bool { return n.User == user && match(n) })
	if len(m.notices) == before {
		return false
	}
	m.Store.saveNotices(m.notices)
	return true
}

// noticesFile은 결과 알림 파일이다(기록과 같은 디렉터리).
const noticesFile = "notices.json"

func (s *Store) loadNotices() []notice {
	if s.dir == "" {
		return nil
	}
	b, err := os.ReadFile(filepath.Join(s.dir, noticesFile))
	if err != nil {
		return nil
	}
	var out []notice
	if err := json.Unmarshal(b, &out); err != nil {
		log.Printf("disk usage: notices are not readable: %v", err)
		return nil
	}
	return out
}

func (s *Store) saveNotices(list []notice) {
	if s.dir == "" {
		return
	}
	b, err := json.Marshal(list)
	if err == nil {
		err = os.MkdirAll(s.dir, 0o700)
	}
	tmp := filepath.Join(s.dir, ".tmp-notices-"+strconv.Itoa(os.Getpid()))
	if err == nil {
		err = os.WriteFile(tmp, b, 0o600)
	}
	if err == nil {
		err = os.Rename(tmp, filepath.Join(s.dir, noticesFile))
	}
	if err != nil {
		log.Printf("disk usage: save notices: %v", err)
	}
}
