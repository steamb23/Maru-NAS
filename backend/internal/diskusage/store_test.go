package diskusage

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"maru/backend/internal/api"
)

func meta(target, mode, user string, started int64) Meta {
	return Meta{ID: NewID(), Target: target, Name: "데이터", Kind: api.DiskUsageDisk, Mode: mode, User: user, State: api.DiskUsageDone,
		Started: started, Finished: started + 60}
}

func TestStoreRoundTrip(t *testing.T) {
	root := filepath.Join(t.TempDir(), "disk-usage")
	s := OpenStore(root)
	a, b := file("a", 5*mib), file("b", 5*mib)
	a.ino, b.ino = 7, 7
	src := sample()
	src.kids = append(src.kids, dir("링크", a, b))
	tr := build(t, src)
	m, err := s.Save(meta("/srv/disk", "full", "u", 100), tr)
	if err != nil || m.Stored == 0 || m.Size != tr.Dirs[0].Size {
		t.Fatalf("save = %+v, %v", m, err)
	}
	st, _ := os.Stat(filepath.Join(root, m.ID+".gz"))
	if st.Mode().Perm() != 0o600 {
		t.Errorf("mode = %v", st.Mode())
	}
	os.WriteFile(filepath.Join(root, "0123456789abcdef.gz"), []byte("broken"), 0o600)
	os.WriteFile(filepath.Join(root, "other.json"), []byte("{}"), 0o600)
	s = OpenStore(root)
	if l := s.List(); len(l) != 1 || l[0].ID != m.ID || l[0].Stored != m.Stored {
		t.Fatalf("list = %+v", l)
	}
	_, got, err := s.Load(m.ID)
	if err != nil {
		t.Fatal(err)
	}
	check(t, got)
	if got.Dirs[0] != tr.Dirs[0] || len(got.Links) != 1 || len(got.Files) != len(tr.Files) {
		t.Errorf("tree = %+v", got.Dirs[0])
	}
	if _, err := os.Stat(filepath.Join(root, "other.json")); err != nil {
		t.Error("모르는 파일을 지움")
	}
	if s.Delete([]string{m.ID, "없음"}) != 1 || len(s.List()) != 0 {
		t.Error("지워지지 않음")
	}
	if _, _, err := s.Load(m.ID); !errors.Is(err, ErrNotFound) {
		t.Errorf("err = %v", err)
	}
}

// 조작한 id로는 저장소 밖의 파일을 읽거나 쓰거나 지울 수 없다.
func TestStoreRejectsForgedID(t *testing.T) {
	base := t.TempDir()
	s := OpenStore(filepath.Join(base, "disk-usage"))
	tr := build(t, sample())
	m, err := s.Save(meta("/srv/disk", "full", "u", 100), tr)
	if err != nil {
		t.Fatal(err)
	}
	const forged = "../victim"
	victim := filepath.Join(base, "victim.gz")
	want, err := os.ReadFile(filepath.Join(base, "disk-usage", m.ID+".gz"))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(victim, want, 0o600); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"", forged, "/etc/passwd", m.ID + "/../" + m.ID, strings.ToUpper("abcdef0123456789"), m.ID + "\n"} {
		if p, err := s.path(id); err == nil {
			t.Errorf("path(%q) = %q", id, p)
		}
	}
	if _, _, err := s.Load(forged); !errors.Is(err, ErrNotFound) {
		t.Errorf("load: %v", err)
	}
	if n := s.Delete([]string{forged}); n != 0 {
		t.Errorf("deleted %d", n)
	}
	// 목록에 잘못된 id가 들어 있어도 경로를 만드는 곳에서 막는다.
	bad := m
	bad.ID = forged
	s.metas[forged] = bad
	if _, _, err := s.Load(forged); err == nil {
		t.Error("저장소 밖의 파일을 읽음")
	}
	s.Delete([]string{forged})
	if _, err := s.Save(bad, tr); err == nil {
		t.Error("저장소 밖에 씀")
	}
	if got, err := os.ReadFile(victim); err != nil || !bytes.Equal(got, want) {
		t.Errorf("저장소 밖의 파일이 바뀜: %v", err)
	}
	if _, _, err := s.Load(m.ID); err != nil {
		t.Errorf("정상 기록: %v", err)
	}
}

func TestStoreKeeps(t *testing.T) {
	s := OpenStore(t.TempDir())
	tr := build(t, sample())
	for i := range int64(KeepDone + 3) {
		if _, err := s.Save(meta("/srv/disk", "full", "u", i), tr); err != nil {
			t.Fatal(err)
		}
	}
	s.Save(meta("/srv/disk", "own", "u", 1), tr)
	s.Save(meta("/srv/disk", "own", "v", 1), tr)
	if n := len(s.List()); n != KeepDone+2 {
		t.Errorf("기록 %d개", n)
	}
	for i := range int64(2) {
		p := meta("/srv/disk", "full", "u", 1000+i)
		p.State = api.DiskUsageStopped
		s.Save(p, tr)
	}
	if n := len(s.List()); n != KeepDone+3 {
		t.Errorf("중지 기록을 더한 뒤 %d개", n)
	}
	// 끝까지 마친 기록이 생기면 중지된 기록은 지운다.
	s.Save(meta("/srv/disk", "full", "u", 2000), tr)
	for _, m := range s.List() {
		if m.State != api.DiskUsageDone {
			t.Errorf("중지된 기록이 남음: %+v", m)
		}
	}
}

func TestStoreChanges(t *testing.T) {
	s := OpenStore(t.TempDir())
	s.Now = func() time.Time { return time.Unix(5000, 0) }
	// 스캔한 때 집계되지 않은 크기(Used-Size)는 결과를 고쳐도 그대로다.
	first := meta("/srv/disk", "full", "u", 100)
	first.Used = 4096 * mib
	m, _ := s.Save(first, build(t, sample()))
	missing := m.Used - m.Size
	got, err := s.MarkRemoved(m.ID, []string{"/srv/disk/미디어/표지.jpg", "/srv/disk/백업/옛 자료.zip", "/srv/other/x", "/srv/disk"}, "trash")
	if err != nil || got.Changed != 2 || got.Trashed != 33*mib || got.Size != m.Size-33*mib {
		t.Fatalf("removed = %+v, %v", got, err)
	}
	sub := build(t, dir("/srv/disk/백업", file("새 자료.zip", 40*mib)))
	got, err = s.ReplaceDir(m.ID, "/srv/disk/백업", sub)
	if err != nil || got.Changed != 1 || got.Trashed != 3*mib || len(got.Rescans) != 1 || got.Rescans[0].At != 5_000_000 {
		t.Fatalf("replaced = %+v, %v", got, err)
	}
	if missing <= 0 || got.Used-got.Size != missing {
		t.Errorf("uncounted = %d, want %d", got.Used-got.Size, missing)
	}
	if got, err = s.ReplaceDir(m.ID, "/srv/disk/백업", nil); err != nil || len(got.Rescans) != 1 {
		t.Fatalf("gone = %+v, %v", got, err)
	}
	if _, err := s.ReplaceDir(m.ID, "/srv/disk/백업", sub); !errors.Is(err, ErrStale) {
		t.Errorf("없는 폴더: %v", err)
	}
	// 다시 열어도 고친 결과다.
	s = OpenStore(s.dir)
	again, tr, err := s.Load(m.ID)
	if err != nil || again.Size != got.Size || tr.Dirs[0].Size != got.Size {
		t.Errorf("reloaded = %+v, %v", again, err)
	}
	if !s.Lock(m.ID) || s.Lock(m.ID) || !s.Locked([]string{m.ID}) {
		t.Error("lock")
	}
	s.Unlock(m.ID)
	if s.Locked([]string{m.ID}) {
		t.Error("unlock")
	}
}

func TestMemoryStore(t *testing.T) {
	s := OpenStore("")
	tr := build(t, sample())
	var last Meta
	for i := range int64(4) {
		last, _ = s.Save(meta("/srv/disk", "full", "u", i), tr)
	}
	if _, got, err := s.Load(last.ID); err != nil || got != tr || len(s.List()) != 4 {
		t.Errorf("memory store: %v", err)
	}
}
