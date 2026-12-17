package server

import (
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"maru/backend/internal/api"
	"maru/backend/internal/auth"
	"maru/backend/internal/diskusage"
	"maru/backend/internal/omv/omvfake"
)

var fakeNcdu = sync.OnceValues(func() (string, error) {
	dir, err := os.MkdirTemp("", "fakencdu")
	if err != nil {
		return "", err
	}
	p := filepath.Join(dir, "ncdu")
	out, err := exec.Command("go", "build", "-o", p, "maru/backend/cmd/fakencdu").CombinedOutput()
	if err != nil {
		return "", fmt.Errorf("%v: %s", err, out)
	}
	return p, nil
})

type testAccounts struct{ gone string }

func (testAccounts) Name(uid uint32) string    { return fmt.Sprintf("u%d", uid) }
func (a testAccounts) Exists(name string) bool { return name != a.gone }

type diskEnv struct {
	ncdu string
	*filesEnv
	m *diskusage.Manager
}

// newDiskEnv는 공유 폴더 docs·미디어와 가짜 ncdu가 있는 환경이다.
func newDiskEnv(t *testing.T, o envOptions) *diskEnv {
	t.Helper()
	bin, err := fakeNcdu()
	if err != nil {
		t.Fatal(err)
	}
	// 실행 파일 옆의 설정(느리게 등)을 시험마다 따로 두려고 복사한다.
	dir := t.TempDir()
	o.ncdu = filepath.Join(dir, "ncdu")
	b, err := os.ReadFile(bin)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(o.ncdu, b, 0o755); err != nil {
		t.Fatal(err)
	}
	if o.diskAccounts == nil {
		o.diskAccounts = testAccounts{}
	}
	m := diskusage.NewManager(diskusage.OpenStore(filepath.Join(dir, "records")))
	o.diskUsage = m
	e := newFilesEnv(t, o)
	m.Now, m.Store.Now = e.clk.Now, e.clk.Now
	t.Cleanup(m.Close)
	e.shares(omvfake.Version85)
	e.big("media/movie.mkv", 5)
	e.big("media/sub/clip.mp4", 3)
	e.file("docs/a.txt", strings.Repeat("a", 5000))
	admin := e.browser()
	admin.login("admin", "admin")
	wantStatus(t, admin.do(http.MethodPost, "/api/site/files/refresh", struct{}{}), http.StatusOK)
	return &diskEnv{o.ncdu, e, m}
}

// big은 디스크 안에 크기가 mib MiB인 희소 파일을 만든다.
func (e *filesEnv) big(rel string, mib int64) string {
	e.t.Helper()
	p := filepath.Join(e.disk, rel)
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		e.t.Fatal(err)
	}
	f, err := os.Create(p)
	if err != nil {
		e.t.Fatal(err)
	}
	defer f.Close()
	if err := f.Truncate(mib << 20); err != nil {
		e.t.Fatal(err)
	}
	return p
}

func (e *diskEnv) totp() *browser {
	e.t.Helper()
	b := e.browser()
	b.login("totp", "totp")
	wantStatus(e.t, b.do(http.MethodPost, "/api/login/verify", api.VerifyRequest{Response: "123456"}), http.StatusOK)
	return b
}

func (e *diskEnv) elevate(b *browser) {
	e.t.Helper()
	wantStatus(e.t, b.do(http.MethodPost, "/api/helper/elevation", api.ElevationRequest{Password: "totp"}), http.StatusOK)
}

func (e *diskEnv) start(b *browser, req api.DiskUsageScanRequest) api.DiskUsageScan {
	e.t.Helper()
	rec := b.do(http.MethodPost, "/api/disk-usage/scans", req)
	wantStatus(e.t, rec, http.StatusAccepted)
	return decode[api.DiskUsageScan](e.t, rec)
}

func (e *diskEnv) wait(b *browser, id string) api.DiskUsageScan {
	e.t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for {
		v := decode[api.DiskUsageScan](e.t, b.do(http.MethodGet, "/api/disk-usage/scans/"+id, nil))
		if v.State != api.DiskUsageRunning {
			return v
		}
		if time.Now().After(deadline) {
			e.t.Fatalf("스캔이 끝나지 않음: %+v", v)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func (e *diskEnv) scan(b *browser, req api.DiskUsageScanRequest) api.DiskUsageScan {
	e.t.Helper()
	v := e.wait(b, e.start(b, req).ID)
	if v.State != api.DiskUsageDone || v.Saved == "" {
		e.t.Fatalf("scan = %+v\n%s", v, e.logs)
	}
	return v
}

func (e *diskEnv) targets(b *browser) api.DiskUsageTargets {
	e.t.Helper()
	rec := b.do(http.MethodGet, "/api/disk-usage/targets", nil)
	wantStatus(e.t, rec, http.StatusOK)
	return decode[api.DiskUsageTargets](e.t, rec)
}

func (e *diskEnv) slow(ms int) {
	e.t.Helper()
	if err := os.WriteFile(filepath.Join(filepath.Dir(e.ncdu), "fakencdu.json"), fmt.Appendf(nil, `{"delayMs":%d}`, ms), 0o644); err != nil {
		e.t.Fatal(err)
	}
}

func names(c api.DiskUsageChildren) []string {
	var out []string
	for _, i := range c.Items {
		out = append(out, i.Name)
	}
	return out
}

func TestDiskUsageOwnScan(t *testing.T) {
	e := newDiskEnv(t, envOptions{})
	b := e.browser()
	b.login("user", "user")
	media := e.disk + "/media"

	ts := e.targets(b)
	if ts.Admin || ts.CanFull || len(ts.Targets) != 3 {
		t.Fatalf("targets = %+v", ts)
	}
	for _, x := range ts.Targets {
		if x.Kind == api.DiskUsageDisk || x.Full || !x.Own || x.Disk != "" {
			t.Errorf("target = %+v", x)
		}
	}
	// 보이지 않는 곳과 전체 스캔은 시작할 수 없다.
	wantCode(t, b.do(http.MethodPost, "/api/disk-usage/scans", api.DiskUsageScanRequest{Target: e.disk, Mode: api.DiskUsageOwn}), http.StatusForbidden, api.ErrOutsideRoots)
	wantCode(t, b.do(http.MethodPost, "/api/disk-usage/scans", api.DiskUsageScanRequest{Target: media, Mode: api.DiskUsageFull}), http.StatusForbidden, api.ErrElevationNotAllowed)

	v := e.scan(b, api.DiskUsageScanRequest{Target: media, Mode: api.DiskUsageOwn})
	res := "/api/disk-usage/results/" + v.Saved
	c := decode[api.DiskUsageChildren](t, b.do(http.MethodGet, res+"/children", nil))
	if got := names(c); !slices.Equal(got, []string{"movie.mkv", "sub"}) || c.Size < 8<<20 || c.Items[0].Owner != "" {
		t.Fatalf("children = %+v", c)
	}
	c = decode[api.DiskUsageChildren](t, b.do(http.MethodGet, res+"/children?dir="+q(media+"/sub"), nil))
	if !slices.Equal(names(c), []string{"clip.mp4"}) {
		t.Fatalf("sub = %+v", c)
	}
	c = decode[api.DiskUsageChildren](t, b.do(http.MethodGet, res+"/children?sort=name&order=asc", nil))
	if !slices.Equal(names(c), []string{"sub", "movie.mkv"}) || c.Items[0].Rank != 2 {
		t.Fatalf("by name = %+v", c)
	}
	// 모르는 순서와, 비교 기록 없는 증가량순은 거절한다.
	for _, bad := range []string{"sort=owner", "sort=size&order=up", "sort=delta"} {
		wantCode(t, b.do(http.MethodGet, res+"/children?"+bad, nil), http.StatusBadRequest, api.ErrBadRequest)
	}
	wantStatus(t, b.do(http.MethodGet, res+"/children?dir="+q(media+"/none"), nil), http.StatusNotFound)
	wantStatus(t, b.do(http.MethodGet, res+"/children?dir="+q("/etc"), nil), http.StatusBadRequest)
	n := decode[api.DiskUsageNode](t, b.do(http.MethodGet, res+"/map", nil))
	if len(n.Children) != 2 || n.Children[0].Path != media+"/movie.mkv" {
		t.Fatalf("map = %+v", n)
	}
	fs := decode[api.DiskUsageFiles](t, b.do(http.MethodGet, res+"/files?kind=video&limit=1", nil))
	if fs.Total != 2 || len(fs.Items) != 1 || fs.Items[0].Dir != media {
		t.Fatalf("files = %+v", fs)
	}
	if k := decode[[]api.DiskUsageKind](t, b.do(http.MethodGet, res+"/kinds", nil)); len(k) == 0 || k[0].Kind != "video" {
		t.Fatalf("kinds = %+v", k)
	}
	if a := decode[[]api.DiskUsageGroup](t, b.do(http.MethodGet, res+"/ages", nil)); len(a) != diskusage.AgeBuckets {
		t.Fatalf("ages = %+v", a)
	}
	wantCode(t, b.do(http.MethodGet, res+"/owners", nil), http.StatusForbidden, api.ErrAdminRequired)

	// 다른 사용자는 관리자여도 남의 내 권한 스캔을 보지도 지우지도 못한다.
	o := e.totp()
	wantStatus(t, o.do(http.MethodGet, res+"/children", nil), http.StatusNotFound)
	wantStatus(t, o.do(http.MethodPost, "/api/disk-usage/results/delete", api.DiskUsageDeleteRequest{IDs: []string{v.Saved}}), http.StatusNotFound)
	if l := decode[api.DiskUsageRecords](t, o.do(http.MethodGet, "/api/disk-usage/results?target="+q(media), nil)); len(l.Records) != 0 {
		t.Fatalf("남의 기록이 보임: %+v", l)
	}

	// 증가량: 파일을 더하고 다시 스캔한다.
	e.big("media/sub/new.mkv", 7)
	e.clk.Add(time.Minute)
	v2 := e.scan(b, api.DiskUsageScanRequest{Target: media, Mode: api.DiskUsageOwn})
	g := decode[api.DiskUsageGrowth](t, b.do(http.MethodGet, "/api/disk-usage/results/"+v2.Saved+"/growth?base="+v.Saved, nil))
	if g.Delta != 7<<20 || len(g.Items) != 1 || g.Items[0].Path != media+"/sub" {
		t.Fatalf("growth = %+v", g)
	}
	wantStatus(t, b.do(http.MethodGet, "/api/disk-usage/results/"+v2.Saved+"/growth?base="+v2.Saved, nil), http.StatusBadRequest)
	// 이전 기록의 폴더는 다시 스캔하지 않는다.
	wantCode(t, b.do(http.MethodPost, "/api/disk-usage/scans", api.DiskUsageScanRequest{Result: v.Saved, Dir: media + "/sub"}), http.StatusConflict, api.ErrScanOutdated)

	// 폴더 하나만 다시 스캔한다.
	e.big("media/sub/more.mkv", 2)
	if s := e.scan(b, api.DiskUsageScanRequest{Result: v2.Saved, Dir: media + "/sub"}); s.Saved != v2.Saved {
		t.Fatalf("rescan = %+v", s)
	}
	l := decode[api.DiskUsageRecords](t, b.do(http.MethodGet, "/api/disk-usage/results?target="+q(media), nil))
	if len(l.Records) != 2 || l.Records[0].ID != v2.Saved || len(l.Records[0].Rescans) != 1 || l.Records[0].Size-l.Records[1].Size != 9<<20 {
		t.Fatalf("records = %+v", l)
	}
	// 없어진 폴더는 오류이고, gone이면 결과에서 뺀다.
	os.RemoveAll(media + "/sub")
	wantCode(t, b.do(http.MethodPost, "/api/disk-usage/scans", api.DiskUsageScanRequest{Result: v2.Saved, Dir: media + "/sub"}), http.StatusNotFound, api.ErrNotFound)
	if s := e.start(b, api.DiskUsageScanRequest{Result: v2.Saved, Dir: media + "/sub", Gone: true}); s.State != api.DiskUsageDone {
		t.Fatalf("gone = %+v", s)
	}
	c = decode[api.DiskUsageChildren](t, b.do(http.MethodGet, "/api/disk-usage/results/"+v2.Saved+"/children", nil))
	if !slices.Equal(names(c), []string{"movie.mkv"}) {
		t.Fatalf("after gone = %+v", c)
	}

	// 지운 파일만 결과에서 뺀다.
	e.big("media/keep.mkv", 1)
	rec := decode[api.DiskUsageRecord](t, b.do(http.MethodPost, "/api/disk-usage/results/"+v2.Saved+"/removed",
		api.DiskUsageRemovedRequest{Paths: []string{media + "/movie.mkv"}, Action: "trash"}))
	if rec.Changed != 0 {
		t.Fatalf("있는 파일을 뺌: %+v", rec)
	}
	os.Remove(media + "/movie.mkv")
	rec = decode[api.DiskUsageRecord](t, b.do(http.MethodPost, "/api/disk-usage/results/"+v2.Saved+"/removed",
		api.DiskUsageRemovedRequest{Paths: []string{media + "/movie.mkv", "/etc/none"}, Action: "trash"}))
	if rec.Changed != 1 || rec.Trashed != 5<<20 {
		t.Fatalf("removed = %+v", rec)
	}

	// 알림과 지우기
	ns := decode[api.NotificationsResponse](t, b.do(http.MethodGet, "/api/notifications", nil))
	var mine []api.Notice
	for _, n := range ns.Notices {
		if n.Code == api.NoticeScanDone {
			mine = append(mine, n)
		}
	}
	if len(mine) != 2 || !slices.Equal(mine[0].Items, []string{"미디어", "share"}) || !mine[0].Dismissible {
		t.Fatalf("notices = %+v", ns.Notices)
	}
	wantStatus(t, o.do(http.MethodDelete, "/api/notifications/"+mine[0].ID, nil), http.StatusNotFound)
	wantStatus(t, b.do(http.MethodDelete, "/api/notifications?through="+mine[0].ID, nil), http.StatusNoContent)
	if got := e.m.NoticesFor("user"); len(got) != 0 {
		t.Fatalf("남은 알림 = %+v", got)
	}
	wantStatus(t, b.do(http.MethodPost, "/api/disk-usage/results/delete", api.DiskUsageDeleteRequest{IDs: []string{v.Saved, v2.Saved}}), http.StatusNoContent)
	if n := len(e.m.Store.List()); n != 0 {
		t.Fatalf("남은 기록 %d", n)
	}
	if strings.Contains(e.logs.String(), "movie") || strings.Contains(e.logs.String(), media) {
		t.Errorf("경로가 로그에 남음:\n%s", e.logs)
	}
}

func TestDiskUsageFullScan(t *testing.T) {
	e := newDiskEnv(t, envOptions{})
	admin := e.browser()
	admin.login("admin", "admin")
	// 권한 상승을 할 수 없는 관리자에게는 디스크가 없다(디스크 최상위 보기가 꺼져 있으면).
	if ts := e.targets(admin); ts.CanFull || len(ts.Targets) != 3 {
		t.Fatalf("admin targets = %+v", ts)
	}
	b := e.totp()
	ts := e.targets(b)
	if !ts.CanFull || len(ts.Targets) != 5 || ts.Targets[0].Path != e.disk || !ts.Targets[0].Full || ts.Targets[0].Own ||
		ts.Targets[1].Kind != api.DiskUsageSystem || ts.Targets[0].Used != 1<<39 {
		t.Fatalf("targets = %+v", ts)
	}
	req := api.DiskUsageScanRequest{Target: e.disk, Mode: api.DiskUsageFull}
	wantCode(t, b.do(http.MethodPost, "/api/disk-usage/scans", req), http.StatusForbidden, api.ErrElevationRequired)
	e.elevate(b)
	v := e.scan(b, req)
	c := decode[api.DiskUsageChildren](t, b.do(http.MethodGet, "/api/disk-usage/results/"+v.Saved+"/children", nil))
	if !slices.Equal(names(c), []string{"media", "docs"}) || c.Items[0].Owner == "" {
		t.Fatalf("children = %+v", c)
	}
	if o := decode[[]api.DiskUsageOwner](t, b.do(http.MethodGet, "/api/disk-usage/results/"+v.Saved+"/owners", nil)); len(o) != 1 || o[0].Name == "" {
		t.Fatalf("owners = %+v", o)
	}
	// 공유 폴더는 자기 기록이 없으면 디스크의 기록을 쓴다.
	for _, x := range e.targets(b).Targets {
		if x.Kind == api.DiskUsageShare && (x.Latest == nil || x.Latest.Target != e.disk || x.Disk != e.disk) {
			t.Errorf("share latest = %+v", x)
		}
	}
	// 권한 상승을 할 수 없는 관리자는 전체 결과를 보거나 지우지 못한다.
	wantStatus(t, admin.do(http.MethodGet, "/api/disk-usage/results/"+v.Saved+"/children", nil), http.StatusNotFound)
	wantStatus(t, admin.do(http.MethodPost, "/api/disk-usage/results/delete", api.DiskUsageDeleteRequest{IDs: []string{v.Saved}}), http.StatusNotFound)
	// 시스템 디스크와 공유 폴더의 전체 스캔
	e.scan(b, api.DiskUsageScanRequest{Target: e.helper.System(), Mode: api.DiskUsageFull})
	e.scan(b, api.DiskUsageScanRequest{Target: e.disk + "/media", Mode: api.DiskUsageFull})

	// 권한 상승 정책을 켜면 그 단계를 거치지 않은 세션은 전체 결과를 열지 못한다.
	id := b.cookies[SessionCookie].Value
	wantStatus(t, b.do(http.MethodPut, "/api/site/security", api.SecurityPolicyRequest{Security: &api.SecurityPolicy{Elevation: api.SecurityTwoFactor}}), http.StatusNoContent)
	wantStatus(t, b.do(http.MethodGet, "/api/disk-usage/results/"+v.Saved+"/children", nil), http.StatusOK)
	e.store.Update(id, func(s *auth.Session) { s.Assurance = auth.AssurancePassword })
	wantCode(t, b.do(http.MethodGet, "/api/disk-usage/results/"+v.Saved+"/children", nil), http.StatusForbidden, api.ErrSecurityRequired)
}

func TestDiskUsageLimitsAndStop(t *testing.T) {
	e := newDiskEnv(t, envOptions{})
	e.slow(300)
	b := e.totp()
	e.elevate(b)
	full := api.DiskUsageScanRequest{Target: e.disk, Mode: api.DiskUsageFull}
	v := e.start(b, full)
	wantCode(t, b.do(http.MethodPost, "/api/disk-usage/scans", full), http.StatusConflict, api.ErrScanBusy)
	// 다른 대상은 같은 사용자도, 같은 디스크에서도 함께 스캔한다.
	for _, req := range []api.DiskUsageScanRequest{
		{Target: e.helper.Home("totp"), Mode: api.DiskUsageOwn},
		{Target: e.helper.System(), Mode: api.DiskUsageFull},
		{Target: e.disk + "/media", Mode: api.DiskUsageFull},
	} {
		x := e.start(b, req)
		if n := len(e.targets(b).Scans); n != 2 {
			t.Fatalf("scans = %d", n)
		}
		wantStatus(t, b.do(http.MethodDelete, "/api/disk-usage/scans/"+x.ID, nil), http.StatusNoContent)
		e.wait(b, x.ID)
	}
	u := e.browser()
	u.login("user", "user")
	wantStatus(t, u.do(http.MethodDelete, "/api/disk-usage/scans/"+v.ID, nil), http.StatusNotFound)
	if s := e.targets(u).Scans; len(s) != 0 {
		t.Fatalf("남의 스캔이 보임: %+v", s)
	}
	// 다른 관리자는 경로 없이 보고 중지할 수 있다.
	admin := e.browser()
	admin.login("admin", "admin")
	if s := e.targets(admin).Scans; len(s) != 1 || s[0].Mine || s[0].Current != "" {
		t.Fatalf("scans = %+v", s)
	}
	time.Sleep(50 * time.Millisecond)
	wantStatus(t, admin.do(http.MethodDelete, "/api/disk-usage/scans/"+v.ID, nil), http.StatusNoContent)
	if s := e.wait(b, v.ID); s.State != api.DiskUsageStopped || s.Saved == "" {
		t.Fatalf("stopped = %+v", s)
	}
	if n := e.m.NoticesFor("totp"); len(n) != 0 {
		t.Fatalf("직접 멈춘 스캔을 알림: %+v", n)
	}

	// 정책을 올리면 조건을 채우지 못하는 전체 스캔은 멈춘다. 로그아웃만으로는 멈추지 않는다.
	id := b.cookies[SessionCookie].Value
	e.store.Update(id, func(s *auth.Session) { s.Assurance = auth.AssuranceLogin })
	v = e.start(b, full)
	wantStatus(t, b.do(http.MethodPost, "/api/logout", struct{}{}), http.StatusNoContent)
	b = e.totp()
	if s := e.targets(b).Scans; len(s) != 1 {
		t.Fatalf("로그아웃으로 멈춤: %+v", s)
	}
	wantStatus(t, b.do(http.MethodPut, "/api/site/security", api.SecurityPolicyRequest{Security: &api.SecurityPolicy{Elevation: api.SecurityTwoFactor}}), http.StatusNoContent)
	if s := e.wait(b, v.ID); s.State != api.DiskUsageInterrupted || s.Code != diskusage.CodeSecurity {
		t.Fatalf("policy = %+v", s)
	}
}

func TestDiskUsageErrors(t *testing.T) {
	e := newDiskEnv(t, envOptions{noScan: true, diskAccounts: testAccounts{gone: "user"}})
	b := e.totp()
	e.elevate(b)
	wantCode(t, b.do(http.MethodPost, "/api/disk-usage/scans", api.DiskUsageScanRequest{Target: e.disk, Mode: api.DiskUsageFull}), http.StatusConflict, api.ErrScanUnavailable)

	// 없어진 계정의 기록은 관리자가 내용을 보지 않고 지운다.
	u := e.browser()
	u.login("user", "user")
	v := e.scan(u, api.DiskUsageScanRequest{Target: e.helper.Home("user"), Mode: api.DiskUsageOwn})
	ts := e.targets(b)
	if len(ts.Detached) != 1 || !ts.Detached[0].Latest.Hidden || ts.Detached[0].Latest.Files != 0 || ts.Detached[0].Latest.User != "user" || ts.Detached[0].Stored == 0 {
		t.Fatalf("detached = %+v", ts.Detached)
	}
	wantStatus(t, b.do(http.MethodGet, "/api/disk-usage/results/"+v.Saved+"/children", nil), http.StatusNotFound)
	wantStatus(t, b.do(http.MethodPost, "/api/disk-usage/results/delete", api.DiskUsageDeleteRequest{IDs: []string{v.Saved}}), http.StatusNoContent)

	os.Remove(e.ncdu)
	wantCode(t, u.do(http.MethodPost, "/api/disk-usage/scans", api.DiskUsageScanRequest{Target: e.helper.Home("user"), Mode: api.DiskUsageOwn}), http.StatusConflict, api.ErrToolMissing)
}

// 공유 폴더 권한 따르기를 켜면 숨긴 공유 폴더는 대상에서 빠지고, 이미 있는 결과에서도 빠진다.
func TestDiskUsageHiddenShare(t *testing.T) {
	e := newDiskEnv(t, envOptions{})
	admin := e.browser()
	admin.login("admin", "admin")
	wantStatus(t, admin.do(http.MethodPut, "/api/site/files", api.FilesSettingsRequest{ShowDisks: new(true)}), http.StatusOK)
	v := e.scan(admin, api.DiskUsageScanRequest{Target: e.disk, Mode: api.DiskUsageOwn})
	m := e.scan(admin, api.DiskUsageScanRequest{Target: e.disk + "/media", Mode: api.DiskUsageOwn})
	wantStatus(t, admin.do(http.MethodPut, "/api/site/files", api.FilesSettingsRequest{FollowPrivileges: new(true)}), http.StatusOK)
	e.fake.SetPluginData(omvfake.PluginData{SharedFolders: []omvfake.SharedFolder{
		{UUID: "u-docs", Name: "docs", MountDir: e.disk, RelDirPath: "docs/"},
		{UUID: "u-media", Name: "미디어", MountDir: e.disk, RelDirPath: "media/", Privileges: []omvfake.Privilege{{Type: "user", Name: "admin", Perms: 0}}}}})
	wantStatus(t, admin.do(http.MethodPost, "/api/site/files/refresh", struct{}{}), http.StatusOK)
	c := decode[api.DiskUsageChildren](t, admin.do(http.MethodGet, "/api/disk-usage/results/"+v.Saved+"/children", nil))
	if slices.Contains(names(c), "media") || !slices.Contains(names(c), "docs") {
		t.Fatalf("children = %+v", c)
	}
	wantCode(t, admin.do(http.MethodGet, "/api/disk-usage/results/"+m.Saved+"/children", nil), http.StatusForbidden, api.ErrOutsideRoots)
	if d := e.targets(admin).Detached; len(d) != 1 || !d[0].Latest.Hidden {
		t.Fatalf("detached = %+v", d)
	}
}
