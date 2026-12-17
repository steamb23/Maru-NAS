package server

import (
	"context"
	"errors"
	"io"
	"log"
	"net/http"
	"net/url"
	"os/user"
	"path"
	"slices"
	"strconv"

	"maru/backend/internal/addons/storage"
	"maru/backend/internal/api"
	"maru/backend/internal/auth"
	"maru/backend/internal/diskusage"
	"maru/backend/internal/files"
	"maru/backend/internal/helper/proto"
	"maru/backend/internal/helper/scan"
)

// 디스크 용량 분석(disk-usage 애드온)의 API. 설계와 열람 범위는 .claude/docs/disk-usage.md.
//
// 모든 라우트는 파일 탐색기의 읽기 조건(requireFiles)을 거친다. 전체 스캔의 결과에는 모든 사용자의 파일 이름이 있으므로
// 권한 상승을 할 수 있는 관리자이면서 권한 상승 정책의 단계를 거친 세션만 읽는다(fullAllowed).

const (
	// maxDiskUsagePage는 한 번에 주는 항목 수의 상한이다.
	maxDiskUsagePage = 500
	// maxDiskUsagePaths는 결과 보정·기록 지우기 한 번의 최대 개수다.
	maxDiskUsagePaths = 500
)

// DiskAccounts는 소유자 이름과 계정이 있는지를 알려 준다. nil이면 호스트의 계정이다.
type DiskAccounts interface {
	// Name은 uid의 사용자 이름이다. 없는 계정이면 빈 문자열이다.
	Name(uid uint32) string
	Exists(name string) bool
}

type hostAccounts struct{}

func (hostAccounts) Name(uid uint32) string {
	u, err := user.LookupId(strconv.FormatUint(uint64(uid), 10))
	if err != nil {
		return ""
	}
	return u.Username
}

func (hostAccounts) Exists(name string) bool {
	_, err := user.Lookup(name)
	var unknown user.UnknownUserError
	// 확인하지 못했으면 있는 계정으로 본다(남의 기록을 지울 수 있게 되는 쪽이므로).
	return !errors.As(err, &unknown)
}

func (h *handler) systemDir() string {
	if h.SystemDir != "" {
		return h.SystemDir
	}
	return "/"
}

// diskScope는 이 요청의 사용자가 볼 수 있는 범위다.
type diskScope struct {
	s      auth.Session
	ticket string
	roots  fileRoots
	// canFull은 전체 스캔과 그 결과를 다룰 수 있는 관리자(권한 상승 가능)인지다.
	canFull bool
	mounts  []storage.MountLabel
}

func (h *handler) diskScope(w http.ResponseWriter, r *http.Request, s auth.Session, ticket string) (diskScope, bool) {
	roots, err := h.roots(r.Context(), s, ticket)
	if err != nil {
		h.writeFilesError(w, s, err)
		return diskScope{}, false
	}
	d := diskScope{s: s, ticket: ticket, roots: roots}
	if s.Admin {
		st, err := h.Helper.Status(r.Context(), ticket)
		if err != nil {
			h.writeHelperError(w, s, err)
			return diskScope{}, false
		}
		d.canFull = st.CanElevate
	}
	if h.Mounts != nil {
		if d.mounts, err = h.Mounts.MountsUnder(h.filesSrvDir()); err != nil {
			log.Printf("disk usage: read mounts: %v", err)
		}
	}
	return d, true
}

// mountOf는 p가 든 데이터 디스크다(가장 안쪽 마운트).
func (d diskScope) mountOf(p string) (storage.MountLabel, bool) {
	var best storage.MountLabel
	for _, m := range d.mounts {
		if files.Within(p, m.MountPoint) && len(m.MountPoint) > len(best.MountPoint) {
			best = m
		}
	}
	return best, best.MountPoint != ""
}

// sees는 기록의 내용을 볼 수 있는지다. 내 권한 스캔은 스캔한 사용자가, 대상이 지금도 파일 탐색기에 보일 때만 본다.
func (d diskScope) sees(m diskusage.Meta) bool {
	if m.Mode == api.DiskUsageFull {
		return d.canFull
	}
	return m.User == d.s.Username && withinRoots(d.roots, m.Target)
}

// deletes는 기록을 지울 수 있는지다. 없어진 계정의 기록은 관리자가 내용을 보지 않고 지운다.
func (d diskScope) deletes(h *handler, m diskusage.Meta) bool {
	if m.Mode == api.DiskUsageFull {
		return d.canFull
	}
	return m.User == d.s.Username || d.canFull && !h.diskAccounts().Exists(m.User)
}

func (h *handler) diskAccounts() DiskAccounts {
	if h.DiskAccounts != nil {
		return h.DiskAccounts
	}
	return hostAccounts{}
}

// record는 기록의 응답이다. 내용을 볼 수 없으면 지울 때 필요한 것만 준다.
func (d diskScope) record(m diskusage.Meta) api.DiskUsageRecord {
	r := m.Record()
	if d.sees(m) {
		return r
	}
	return api.DiskUsageRecord{ID: r.ID, Target: r.Target, Name: r.Name, Kind: r.Kind, Mode: r.Mode, User: r.User, State: r.State, At: r.At,
		Stored: r.Stored, Hidden: true}
}

// statfs는 디스크의 사용량과 크기다. 읽지 못하면 0이다.
func (h *handler) statfs(p string) (used, total int64) {
	f := h.DiskStatfs
	if f == nil {
		f = storage.Statfs
	}
	u, err := f(p)
	if err != nil || u.Total < u.Free {
		return 0, 0
	}
	return int64(u.Total - u.Free), int64(u.Total)
}

// diskTargets는 분석할 수 있는 곳이다: 디스크(관리자), 시스템 디스크(전체 스캔만), 공유 폴더, 홈.
func (h *handler) diskTargets(d diskScope) []api.DiskUsageTarget {
	out := []api.DiskUsageTarget{}
	if d.s.Admin {
		for _, m := range d.mounts {
			t := api.DiskUsageTarget{Path: m.MountPoint, Name: m.Label, Kind: api.DiskUsageDisk, FSType: m.Type, Pool: m.Type == "fuse.mergerfs",
				Full: d.canFull && !scan.Remote(m.Type), Own: withinRoots(d.roots, m.MountPoint)}
			if t.Name == "" {
				t.Name = path.Base(m.MountPoint)
			}
			if t.Full || t.Own {
				t.Used, t.Total = h.statfs(t.Path)
				out = append(out, t)
			}
		}
	}
	if d.canFull {
		t := api.DiskUsageTarget{Path: h.systemDir(), Name: "/", Kind: api.DiskUsageSystem, Full: true}
		t.Used, t.Total = h.statfs(t.Path)
		out = append(out, t)
	}
	folder := func(p, name, kind string, readOnly bool) {
		t := api.DiskUsageTarget{Path: p, Name: name, Kind: kind, Own: true, ReadOnly: readOnly}
		if m, ok := d.mountOf(p); ok {
			t.Disk, t.FSType = m.MountPoint, m.Type
			t.Full = d.canFull && !scan.Remote(m.Type)
			if !slices.ContainsFunc(out, func(o api.DiskUsageTarget) bool { return o.Path == m.MountPoint }) {
				t.Disk = ""
			}
		}
		out = append(out, t)
	}
	for _, sh := range d.roots.Shares {
		if sh.Reachable {
			folder(sh.Path, sh.Name, api.DiskUsageShare, sh.ReadOnly)
		}
	}
	if home := d.roots.Home; home != nil {
		folder(home.Path, home.Name, api.DiskUsageHome, false)
	}
	// 가장 최근 기록. 끝까지 마친 것을 먼저 보고, 공유 폴더와 홈은 자기 기록이 없으면 디스크의 것을 쓴다.
	latest := func(target string) *api.DiskUsageRecord {
		var partial *api.DiskUsageRecord
		for _, m := range h.DiskUsage.Store.List() {
			if m.Target != target || !d.sees(m) {
				continue
			}
			r := m.Record()
			if m.State == api.DiskUsageDone {
				return &r
			}
			if partial == nil {
				partial = &r
			}
		}
		return partial
	}
	for i, t := range out {
		if out[i].Latest = latest(t.Path); out[i].Latest == nil && t.Disk != "" {
			out[i].Latest = latest(t.Disk)
		}
	}
	return out
}

// scanView는 남의 스캔에서 현재 경로를 뺀 상태다.
func scanView(v api.DiskUsageScan, s auth.Session) api.DiskUsageScan {
	if v.Mine = v.User == s.Username; !v.Mine {
		v.Current, v.Dir = "", ""
	}
	return v
}

func (h *handler) diskUsageTargets(w http.ResponseWriter, r *http.Request, s auth.Session, ticket string) {
	d, ok := h.diskScope(w, r, s, ticket)
	if !ok {
		return
	}
	resp := api.DiskUsageTargets{Targets: h.diskTargets(d), Detached: []api.DiskUsageDetached{}, Scans: []api.DiskUsageScan{},
		CanFull: d.canFull, Admin: s.Admin}
	for _, m := range h.DiskUsage.Store.List() {
		if !d.deletes(h, m) || slices.ContainsFunc(resp.Targets, func(t api.DiskUsageTarget) bool { return t.Path == m.Target }) && d.sees(m) {
			continue
		}
		i := slices.IndexFunc(resp.Detached, func(x api.DiskUsageDetached) bool { return x.Target == m.Target && x.Latest.User == m.User })
		if i < 0 {
			resp.Detached = append(resp.Detached, api.DiskUsageDetached{Target: m.Target, Name: m.Name, Latest: d.record(m)})
			i = len(resp.Detached) - 1
		}
		resp.Detached[i].IDs = append(resp.Detached[i].IDs, m.ID)
		resp.Detached[i].Stored += m.Stored
	}
	for _, v := range h.DiskUsage.Running() {
		if s.Admin || v.User == s.Username {
			resp.Scans = append(resp.Scans, scanView(v, s))
		}
	}
	writeJSON(w, http.StatusOK, resp)
}

// startDiskScan은 스캔을 시작한다. 전체 스캔은 도우미가 권한 상승을 확인한다.
func (h *handler) startDiskScan(w http.ResponseWriter, r *http.Request, s auth.Session, ticket string) {
	var req api.DiskUsageScanRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	d, ok := h.diskScope(w, r, s, ticket)
	if !ok {
		return
	}
	dir := ""
	if req.Result != "" {
		m, ok := h.diskRecord(w, d, req.Result)
		if !ok {
			return
		}
		if rel, in := diskusage.Rel(m.Target, req.Dir); !files.ValidPath(req.Dir) || !in || rel == "" {
			writeError(w, http.StatusBadRequest, api.ErrBadRequest, "dir must be a folder inside the result")
			return
		}
		// 이전 기록을 고치면 그 시점의 비교가 틀어진다.
		if m.State != api.DiskUsageDone || h.latestDone(m) != m.ID {
			writeError(w, http.StatusConflict, api.ErrScanOutdated, "only the latest finished result can be updated")
			return
		}
		req.Target, req.Mode, dir = m.Target, m.Mode, req.Dir
	}
	targets := h.diskTargets(d)
	i := slices.IndexFunc(targets, func(t api.DiskUsageTarget) bool { return t.Path == req.Target })
	if i < 0 {
		writeError(w, http.StatusForbidden, api.ErrOutsideRoots, "unknown scan target")
		return
	}
	t := targets[i]
	start := diskusage.StartRequest{Target: t.Path, Name: t.Name, Kind: t.Kind, Mode: req.Mode, User: s.Username, Session: s.ID, Assurance: s.Assurance,
		Result: req.Result, Dir: dir, Gone: req.Gone, Basis: t.Used, Disk: h.systemDir()}
	if m, ok := d.mountOf(t.Path); ok {
		start.Disk = m.MountPoint
	}
	switch {
	case t.Kind == api.DiskUsageDisk || t.Kind == api.DiskUsageSystem:
		start.Used = func() int64 { used, _ := h.statfs(t.Path); return used }
	case t.Latest != nil && t.Latest.Target == t.Path:
		start.Basis = t.Latest.Size
	}
	switch {
	case req.Mode == api.DiskUsageFull && t.Full:
		if lvl := h.securityPolicy().Elevation; !satisfies(s, lvl) {
			writeSecurityRequired(w, lvl)
			return
		}
		folder := dir
		if folder == "" && t.Path != start.Disk {
			folder = t.Path
		}
		start.Open = func(ctx context.Context) (io.ReadCloser, error) {
			return h.Helper.ScanDisk(ctx, ticket, start.Disk, folder)
		}
	case req.Mode == api.DiskUsageOwn && t.Own:
		folder := t.Path
		if dir != "" {
			folder = dir
		}
		if !withinRoots(d.roots, folder) {
			writeError(w, http.StatusForbidden, api.ErrOutsideRoots, "path is outside the folders the file explorer shows")
			return
		}
		start.Open = func(ctx context.Context) (io.ReadCloser, error) { return h.Helper.ScanFolder(ctx, ticket, folder) }
	case req.Mode == api.DiskUsageFull && !d.canFull:
		writeError(w, http.StatusForbidden, api.ErrElevationNotAllowed, "this account cannot elevate")
		return
	default:
		writeError(w, http.StatusBadRequest, api.ErrBadRequest, "this target cannot be scanned this way")
		return
	}
	v, err := h.DiskUsage.Start(r.Context(), start)
	if err != nil {
		h.writeDiskUsageError(w, s, err)
		return
	}
	writeJSON(w, http.StatusAccepted, scanView(v, s))
}

// latestDone은 m과 같은 대상·방식(내 권한이면 사용자도)에서 끝까지 마친 가장 최근 기록이다.
func (h *handler) latestDone(m diskusage.Meta) string {
	for _, o := range h.DiskUsage.Store.List() {
		if sameSeries(o, m) && o.State == api.DiskUsageDone {
			return o.ID
		}
	}
	return ""
}

// sameSeries는 서로 비교할 수 있는 기록인지다.
func sameSeries(a, b diskusage.Meta) bool {
	return a.Target == b.Target && a.Mode == b.Mode && (a.Mode == api.DiskUsageFull || a.User == b.User)
}

func (h *handler) writeDiskUsageError(w http.ResponseWriter, s auth.Session, err error) {
	switch {
	case errors.Is(err, diskusage.ErrBusy):
		writeError(w, http.StatusConflict, api.ErrScanBusy, "a scan of this target is already running")
		return
	case errors.Is(err, diskusage.ErrLimit):
		writeError(w, http.StatusConflict, api.ErrScanLimit, "too many scans are running")
		return
	case errors.Is(err, diskusage.ErrNotFound):
		writeError(w, http.StatusNotFound, api.ErrNotFound, "not found")
		return
	case errors.Is(err, diskusage.ErrStale):
		writeError(w, http.StatusConflict, api.ErrScanOutdated, "the result changed")
		return
	}
	switch proto.CodeOf(err) {
	case proto.CodeToolMissing:
		writeError(w, http.StatusConflict, api.ErrToolMissing, "ncdu is not installed")
	case proto.CodeScanUnavailable:
		writeError(w, http.StatusConflict, api.ErrScanUnavailable, "the scan service is not installed, run the installer again")
	case proto.CodeScanUnsupported:
		writeError(w, http.StatusConflict, api.ErrScanUnsupported, "this file system cannot be scanned")
	case "":
		// 도우미 밖의 실패(저장소 읽기 등)와 연결 실패다.
		h.writeHelperError(w, s, err)
	default:
		h.writeFilesError(w, s, err)
	}
}

func (h *handler) diskScan(w http.ResponseWriter, r *http.Request, s auth.Session, _ string) {
	v, ok := h.DiskUsage.Scan(r.PathValue("id"))
	if !ok || v.User != s.Username && !s.Admin {
		writeError(w, http.StatusNotFound, api.ErrNotFound, "scan not found")
		return
	}
	writeJSON(w, http.StatusOK, scanView(v, s))
}

func (h *handler) stopDiskScan(w http.ResponseWriter, r *http.Request, s auth.Session, _ string) {
	id := r.PathValue("id")
	v, ok := h.DiskUsage.Scan(id)
	if !ok || v.User != s.Username && !s.Admin || !h.DiskUsage.Stop(id) {
		writeError(w, http.StatusNotFound, api.ErrNotFound, "scan not found")
		return
	}
	log.Printf("disk usage: scan stopped: user=%q by=%q", v.User, s.Username)
	w.WriteHeader(http.StatusNoContent)
}

// diskUsageRecords는 대상의 기록 목록이다(최근 것부터).
func (h *handler) diskUsageRecords(w http.ResponseWriter, r *http.Request, s auth.Session, ticket string) {
	d, ok := h.diskScope(w, r, s, ticket)
	if !ok {
		return
	}
	target := r.URL.Query().Get("target")
	resp := api.DiskUsageRecords{Records: []api.DiskUsageRecord{}}
	for _, m := range h.DiskUsage.Store.List() {
		if m.Target == target && (d.sees(m) || d.deletes(h, m)) {
			resp.Records = append(resp.Records, d.record(m))
		}
	}
	writeJSON(w, http.StatusOK, resp)
}

// deleteDiskRecords는 고른 기록을 지운다. 지울 수 없는 것이 섞여 있으면 아무것도 지우지 않는다.
func (h *handler) deleteDiskRecords(w http.ResponseWriter, r *http.Request, s auth.Session, ticket string) {
	var req api.DiskUsageDeleteRequest
	if !decodeJSONLimit(w, r, &req, maxPreferencesBodyBytes) {
		return
	}
	if len(req.IDs) == 0 || len(req.IDs) > maxDiskUsagePaths {
		writeError(w, http.StatusBadRequest, api.ErrBadRequest, "ids is required")
		return
	}
	d, ok := h.diskScope(w, r, s, ticket)
	if !ok {
		return
	}
	for _, id := range req.IDs {
		m, err := h.DiskUsage.Store.Get(id)
		if errors.Is(err, diskusage.ErrNotFound) {
			// 다른 화면에서 이미 지웠다.
			continue
		}
		if err != nil || !d.deletes(h, m) {
			writeError(w, http.StatusNotFound, api.ErrNotFound, "record not found")
			return
		}
	}
	if h.DiskUsage.Store.Locked(req.IDs) {
		writeError(w, http.StatusConflict, api.ErrScanBusy, "a folder of the result is being scanned")
		return
	}
	n := h.DiskUsage.Store.Delete(req.IDs)
	log.Printf("disk usage: records deleted: user=%q count=%d", s.Username, n)
	w.WriteHeader(http.StatusNoContent)
}

// diskRecord는 내용을 볼 수 있는 기록의 요약이다. 아니면 오류 응답을 쓰고 false다.
func (h *handler) diskRecord(w http.ResponseWriter, d diskScope, id string) (diskusage.Meta, bool) {
	m, err := h.DiskUsage.Store.Get(id)
	switch {
	case err != nil || m.Mode == api.DiskUsageFull && !d.canFull || m.Mode == api.DiskUsageOwn && m.User != d.s.Username:
		writeError(w, http.StatusNotFound, api.ErrNotFound, "record not found")
		return m, false
	case !d.sees(m):
		writeError(w, http.StatusForbidden, api.ErrOutsideRoots, "the scanned folder is not shown in the file explorer")
		return m, false
	}
	if lvl := h.securityPolicy().Elevation; m.Mode == api.DiskUsageFull && !satisfies(d.s, lvl) {
		writeSecurityRequired(w, lvl)
		return m, false
	}
	return m, true
}

// diskView는 기록 id와 비교할 기록 base(query)를 읽은 조회다.
func (h *handler) diskView(w http.ResponseWriter, r *http.Request, s auth.Session, ticket string) (diskusage.View, diskusage.Meta, bool) {
	none := diskusage.View{}
	d, ok := h.diskScope(w, r, s, ticket)
	if !ok {
		return none, diskusage.Meta{}, false
	}
	m, ok := h.diskRecord(w, d, r.PathValue("id"))
	if !ok {
		return none, m, false
	}
	load := func(id string) (*diskusage.Tree, bool) {
		_, t, err := h.DiskUsage.Store.Load(id)
		if err != nil {
			h.writeDiskUsageError(w, s, err)
			return nil, false
		}
		// 공유 폴더 권한 따르기로 숨긴 공유 폴더는 결과에서도 뺀다. 전체 스캔은 관리자가 디스크 전체를 보는 기능이라 빼지 않는다.
		if m.Mode == api.DiskUsageOwn {
			var hidden []string
			for _, p := range d.roots.hidden {
				if rel, in := diskusage.Rel(m.Target, p); in && rel != "" {
					hidden = append(hidden, rel)
				}
			}
			t, _ = t.Without(hidden)
		}
		return t, true
	}
	v := diskusage.View{Root: m.Target}
	if v.Tree, ok = load(m.ID); !ok {
		return none, m, false
	}
	if base := r.URL.Query().Get("base"); base != "" {
		b, ok := h.diskRecord(w, d, base)
		if !ok {
			return none, m, false
		}
		if !sameSeries(b, m) || b.ID == m.ID {
			writeError(w, http.StatusBadRequest, api.ErrBadRequest, "the results cannot be compared")
			return none, m, false
		}
		if v.Base, ok = load(b.ID); !ok {
			return none, m, false
		}
	}
	return v, m, true
}

// diskDir은 query의 dir을 대상 기준 상대 경로로 바꾼다. 비우면 대상 자신이다.
func diskDir(w http.ResponseWriter, q url.Values, root string) (string, bool) {
	p := q.Get("dir")
	if p == "" {
		return "", true
	}
	rel, ok := diskusage.Rel(root, p)
	if !ok || !files.ValidPath(p) {
		writeError(w, http.StatusBadRequest, api.ErrBadRequest, "dir must be inside the target")
		return "", false
	}
	return rel, true
}

// diskPage는 query의 offset과 limit이다.
func diskPage(q url.Values) (offset, limit int) {
	offset, _ = strconv.Atoi(q.Get("offset"))
	limit, _ = strconv.Atoi(q.Get("limit"))
	if limit <= 0 || limit > maxDiskUsagePage {
		limit = maxDiskUsagePage
	}
	return max(offset, 0), limit
}

// childSort는 하위 항목의 순서(sort, order)를 읽는다. 없으면 큰 것부터다. 증가량순은 비교 기록이 있을 때만 쓴다.
func childSort(q url.Values, base bool) (diskusage.ChildSort, bool) {
	s := diskusage.BySize
	switch by := q.Get("sort"); by {
	case "":
	case api.DiskUsageSortSize, api.DiskUsageSortName, api.DiskUsageSortFiles:
		s.By = by
	case api.DiskUsageSortDelta:
		if !base {
			return s, false
		}
		s.By = by
	default:
		return s, false
	}
	switch q.Get("order") {
	case "", "desc":
	case "asc":
		s.Asc = true
	default:
		return s, false
	}
	return s, true
}

func diskUID(q url.Values) *uint32 {
	if n, err := strconv.ParseUint(q.Get("uid"), 10, 32); err == nil {
		v := uint32(n)
		return &v
	}
	return nil
}

// ownerNames는 uid의 이름을 요청 안에서 한 번만 찾는 함수다. 소유자는 관리자에게만 준다.
func (h *handler) ownerNames(s auth.Session) func(uint32) string {
	if !s.Admin {
		return func(uint32) string { return "" }
	}
	seen := map[uint32]string{}
	return func(uid uint32) string {
		n, ok := seen[uid]
		if !ok {
			n = h.diskAccounts().Name(uid)
			seen[uid] = n
		}
		return n
	}
}

func (h *handler) diskChildren(w http.ResponseWriter, r *http.Request, s auth.Session, ticket string) {
	v, _, ok := h.diskView(w, r, s, ticket)
	if !ok {
		return
	}
	q := r.URL.Query()
	rel, ok := diskDir(w, q, v.Root)
	if !ok {
		return
	}
	sort, ok := childSort(q, v.Base != nil)
	if !ok {
		writeError(w, http.StatusBadRequest, api.ErrBadRequest, "unknown sort")
		return
	}
	offset, limit := diskPage(q)
	c, ok := v.Children(rel, sort, offset, limit)
	if !ok {
		writeError(w, http.StatusNotFound, api.ErrNotFound, "folder not found")
		return
	}
	name := h.ownerNames(s)
	for i := range c.Items {
		c.Items[i].Owner = name(c.Items[i].UID)
	}
	writeJSON(w, http.StatusOK, c)
}

func (h *handler) diskMap(w http.ResponseWriter, r *http.Request, s auth.Session, ticket string) {
	v, _, ok := h.diskView(w, r, s, ticket)
	if !ok {
		return
	}
	rel, ok := diskDir(w, r.URL.Query(), v.Root)
	if !ok {
		return
	}
	n, ok := v.Map(rel, diskUID(r.URL.Query()))
	if !ok {
		writeError(w, http.StatusNotFound, api.ErrNotFound, "folder not found")
		return
	}
	writeJSON(w, http.StatusOK, n)
}

func (h *handler) diskFiles(w http.ResponseWriter, r *http.Request, s auth.Session, ticket string) {
	v, _, ok := h.diskView(w, r, s, ticket)
	if !ok {
		return
	}
	q := r.URL.Query()
	rel, ok := diskDir(w, q, v.Root)
	if !ok {
		return
	}
	f := diskusage.FileFilter{Dir: rel, Kind: q.Get("kind"), Ext: q.Get("ext"), ExtSet: q.Has("ext"), UID: diskUID(q), Query: q.Get("q"),
		Oldest: q.Get("sort") == "oldest"}
	f.MinSize, _ = strconv.ParseInt(q.Get("minSize"), 10, 64)
	f.MinAge, _ = strconv.Atoi(q.Get("minAge"))
	offset, limit := diskPage(q)
	out, ok := v.Files(f, offset, limit)
	if !ok {
		writeError(w, http.StatusNotFound, api.ErrNotFound, "folder not found")
		return
	}
	name := h.ownerNames(s)
	for i := range out.Items {
		out.Items[i].Owner = name(out.Items[i].UID)
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *handler) diskKinds(w http.ResponseWriter, r *http.Request, s auth.Session, ticket string) {
	if v, _, ok := h.diskView(w, r, s, ticket); ok {
		writeJSON(w, http.StatusOK, v.Kinds())
	}
}

func (h *handler) diskAges(w http.ResponseWriter, r *http.Request, s auth.Session, ticket string) {
	if v, _, ok := h.diskView(w, r, s, ticket); ok {
		writeJSON(w, http.StatusOK, v.Ages())
	}
}

func (h *handler) diskOwners(w http.ResponseWriter, r *http.Request, s auth.Session, ticket string) {
	if !s.Admin {
		writeError(w, http.StatusForbidden, api.ErrAdminRequired, "admin required")
		return
	}
	v, _, ok := h.diskView(w, r, s, ticket)
	if !ok {
		return
	}
	out := v.Owners()
	name := h.ownerNames(s)
	for i := range out {
		out[i].Name = name(out[i].UID)
		out[i].System = out[i].UID < 1000 || out[i].UID == 65534
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *handler) diskGrowth(w http.ResponseWriter, r *http.Request, s auth.Session, ticket string) {
	v, _, ok := h.diskView(w, r, s, ticket)
	if !ok {
		return
	}
	if v.Base == nil {
		writeError(w, http.StatusBadRequest, api.ErrBadRequest, "base is required")
		return
	}
	base, err := h.DiskUsage.Store.Get(r.URL.Query().Get("base"))
	if err != nil {
		h.writeDiskUsageError(w, s, err)
		return
	}
	delta, items := v.Growth()
	writeJSON(w, http.StatusOK, api.DiskUsageGrowth{Base: base.Record(), Delta: delta, Items: items})
}

// diskRemoved는 지우거나 옮긴 항목을 결과에서 뺀다. 브라우저의 말을 믿지 않고, 사용자 권한으로 보아 없어진 것만 뺀다.
func (h *handler) diskRemoved(w http.ResponseWriter, r *http.Request, s auth.Session, ticket string) {
	var req api.DiskUsageRemovedRequest
	if !decodeJSONLimit(w, r, &req, maxPreferencesBodyBytes) {
		return
	}
	if len(req.Paths) == 0 || len(req.Paths) > maxDiskUsagePaths || req.Action != "trash" && req.Action != "delete" && req.Action != "move" {
		writeError(w, http.StatusBadRequest, api.ErrBadRequest, "paths and action are required")
		return
	}
	d, ok := h.diskScope(w, r, s, ticket)
	if !ok {
		return
	}
	m, ok := h.diskRecord(w, d, r.PathValue("id"))
	if !ok {
		return
	}
	var gone []string
	for _, p := range req.Paths {
		rel, in := diskusage.Rel(m.Target, p)
		if !files.ValidPath(p) || !in || rel == "" || !withinRoots(d.roots, p) {
			continue
		}
		if _, err := h.Helper.Stat(r.Context(), ticket, p); proto.CodeOf(err) == proto.CodeNotFound {
			gone = append(gone, p)
		}
	}
	if len(gone) > 0 {
		var err error
		if m, err = h.DiskUsage.Store.MarkRemoved(m.ID, gone, req.Action); err != nil {
			h.writeDiskUsageError(w, s, err)
			return
		}
	}
	writeJSON(w, http.StatusOK, m.Record())
}

// enforceDiskScans는 정책을 올린 뒤 권한 상승의 조건을 채우지 못하는 전체 스캔을 멈춘다. 시작한 세션이 남아 있으면 그
// 세션의 지금 단계로, 로그아웃했으면 시작할 때의 단계로 본다.
func (h *handler) enforceDiskScans(level string) {
	live := map[string]auth.Assurance{}
	for _, ss := range h.Sessions.List() {
		live[ss.ID] = ss.Assurance
	}
	h.DiskUsage.StopWhere(diskusage.CodeSecurity, func(q diskusage.StartRequest) bool {
		return q.Mode == api.DiskUsageFull && max(q.Assurance, live[q.Session]) < required(level)
	})
}
