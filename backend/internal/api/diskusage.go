package api

// 디스크 용량 분석(disk-usage 애드온)의 API 타입이다. 설계는 .claude/docs/disk-usage.md. 크기는 바이트, 시각은 Unix
// 밀리초다. 경로는 절대 경로다.

// 스캔 방식(DiskUsageScanRequest.Mode, DiskUsageRecord.Mode)
const (
	// DiskUsageFull은 모든 사용자의 파일을 읽기 전용으로 집계한다(권한 상승 필요).
	DiskUsageFull = "full"
	// DiskUsageOwn은 로그인한 사용자가 읽을 수 있는 것만 집계한다.
	DiskUsageOwn = "own"
)

// 대상의 종류(DiskUsageTarget.Kind)
const (
	DiskUsageDisk   = "disk"
	DiskUsageSystem = "system"
	DiskUsageShare  = "share"
	DiskUsageHome   = "home"
)

// 스캔과 기록의 상태
const (
	DiskUsageRunning = "running"
	DiskUsageDone    = "done"
	// DiskUsageStopped는 사용자가 중지한 스캔, DiskUsageInterrupted는 오류·재시작·정책 변경으로 끊긴 스캔이다.
	DiskUsageStopped     = "stopped"
	DiskUsageInterrupted = "interrupted"
)

// DiskUsageTarget은 분석할 수 있는 곳 하나다.
type DiskUsageTarget struct {
	Path string `json:"path"`
	Name string `json:"name"`
	Kind string `json:"kind" tstype:"'disk' | 'system' | 'share' | 'home'"`
	// FSType은 파일 시스템 종류다. Pool이면 다른 디스크를 묶은 것(mergerfs)이라 구성 디스크와 겹쳐 센다.
	FSType string `json:"fsType,omitempty"`
	Pool   bool   `json:"pool,omitempty"`
	// Used와 Total은 디스크의 사용량과 전체 크기다(디스크와 시스템만, 읽지 못하면 없음).
	Used  int64 `json:"used,omitempty"`
	Total int64 `json:"total,omitempty"`
	// Disk는 공유 폴더·홈 폴더가 든 디스크의 경로다. 목록에 있는 디스크가 아니면 없다.
	Disk string `json:"disk,omitempty"`
	// Full과 Own은 이 사용자가 쓸 수 있는 스캔 방식이다.
	Full bool `json:"full"`
	Own  bool `json:"own"`
	// ReadOnly는 공유 폴더 권한이 읽기만 허락한다는 뜻이다.
	ReadOnly bool `json:"readOnly,omitempty"`
	// Latest는 볼 수 있는 가장 최근 기록이다. 공유 폴더·홈 폴더는 자기 기록이 없으면 그 디스크의 기록(Dir이 이 폴더)이다.
	Latest *DiskUsageRecord `json:"latest,omitempty"`
}

// DiskUsageRecord는 스캔 기록 하나다.
type DiskUsageRecord struct {
	ID     string `json:"id"`
	Target string `json:"target"`
	// Name은 스캔할 때의 대상 이름이다.
	Name string `json:"name"`
	Kind string `json:"kind" tstype:"'disk' | 'system' | 'share' | 'home'"`
	Mode string `json:"mode" tstype:"'full' | 'own'"`
	// User는 스캔한 사용자다.
	User  string `json:"user"`
	State string `json:"state" tstype:"'done' | 'stopped' | 'interrupted'"`
	// At은 스캔을 시작한 시각, Seconds는 걸린 시간이다.
	At      int64 `json:"at"`
	Seconds int64 `json:"seconds"`
	Size    int64 `json:"size"`
	Files   int64 `json:"files"`
	Dirs    int64 `json:"dirs"`
	// Unreadable은 읽지 못한 폴더 수다.
	Unreadable int `json:"unreadable"`
	// Used는 스캔이 끝났을 때 디스크의 사용량이다(디스크와 시스템만). Size와의 차이가 집계되지 않은 크기다. 결과를 고치면
	// (폴더 다시 스캔, 지운 항목 빼기) 그 차이가 그대로이게 함께 바뀐다.
	Used int64 `json:"used,omitempty"`
	// Stored는 이 기록이 저장 공간에서 차지하는 크기다.
	Stored int64 `json:"stored"`
	// Rescans는 이 기록에서 나중에 다시 스캔한 폴더다.
	Rescans []DiskUsageRescan `json:"rescans,omitempty"`
	// Changed는 스캔한 뒤 이 화면에서 지우거나 옮겨 결과에서 뺀 항목 수, Trashed는 그 가운데 휴지통으로 옮긴 크기다
	// (휴지통을 비우면 늘어날 공간).
	Changed int   `json:"changed,omitempty"`
	Trashed int64 `json:"trashed,omitempty"`
	// Hidden이면 내용을 볼 수 없고 지우기만 할 수 있다(없어진 계정의 기록을 관리자가 볼 때).
	Hidden bool `json:"hidden,omitempty"`
}

// DiskUsageRescan은 다시 스캔한 폴더와 시각이다.
type DiskUsageRescan struct {
	Path string `json:"path"`
	At   int64  `json:"at"`
}

// DiskUsageScan은 스캔 하나의 진행 상황이다.
type DiskUsageScan struct {
	ID     string `json:"id"`
	Target string `json:"target"`
	Name   string `json:"name"`
	Mode   string `json:"mode" tstype:"'full' | 'own'"`
	User   string `json:"user"`
	// Mine은 이 사용자가 시작한 스캔인지다. 아니면 현재 경로를 주지 않는다.
	Mine bool `json:"mine"`
	// Result와 Dir은 기록의 폴더 하나를 다시 스캔할 때 그 기록과 폴더다.
	Result string `json:"result,omitempty"`
	Dir    string `json:"dir,omitempty"`
	State  string `json:"state" tstype:"'running' | 'done' | 'stopped' | 'interrupted'"`
	// Code는 중단된 이유다(security_required, restarted, incomplete, save_failed, 도우미 오류 코드).
	Code    string `json:"code,omitempty"`
	At      int64  `json:"at"`
	Seconds int64  `json:"seconds"`
	Size    int64  `json:"size"`
	Files   int64  `json:"files"`
	Dirs    int64  `json:"dirs"`
	// Used는 진행률의 기준이 되는 크기다(디스크 사용량, 폴더를 다시 스캔하면 원래 크기). 모르면 없다.
	Used    int64  `json:"used,omitempty"`
	Current string `json:"current,omitempty"`
	// Saved는 끝난 스캔이 남긴 기록이다.
	Saved string `json:"saved,omitempty"`
}

// DiskUsageTargets는 GET /api/disk-usage/targets의 응답이다.
type DiskUsageTargets struct {
	Targets []DiskUsageTarget `json:"targets"`
	// Detached는 지금 목록에 없는 대상의 기록이다(뺀 디스크, 없어진 계정). 대상마다 하나로 묶는다.
	Detached []DiskUsageDetached `json:"detached"`
	// Scans는 진행 중인 스캔이다(관리자는 모두, 그 밖에는 자기 것).
	Scans []DiskUsageScan `json:"scans"`
	// CanFull은 전체 스캔을 할 수 있는 관리자인지다.
	CanFull bool `json:"canFull"`
	// Admin이면 소유자 보기와 디스크 항목을 보인다.
	Admin bool `json:"admin"`
}

// DiskUsageDetached는 목록에 없는 대상 하나의 기록 묶음이다.
type DiskUsageDetached struct {
	Target string   `json:"target"`
	Name   string   `json:"name"`
	IDs    []string `json:"ids"`
	Stored int64    `json:"stored"`
	// Latest는 가장 최근 기록이다. Hidden이면 열 수 없다.
	Latest DiskUsageRecord `json:"latest"`
}

// DiskUsageScanRequest는 POST /api/disk-usage/scans의 요청이다. Result와 Dir이 있으면 그 기록의 폴더 하나만 다시
// 스캔한다(Target과 Mode는 기록의 것을 쓴다).
type DiskUsageScanRequest struct {
	Target string `json:"target,omitempty"`
	Mode   string `json:"mode,omitempty" tstype:"'full' | 'own'"`
	Result string `json:"result,omitempty"`
	Dir    string `json:"dir,omitempty"`
	// Gone이면 다시 스캔할 폴더가 없을 때 오류(404) 대신 그 폴더를 결과에서 뺀다.
	Gone bool `json:"gone,omitempty"`
}

// DiskUsageRecords는 GET /api/disk-usage/results의 응답이다(최근 것부터).
type DiskUsageRecords struct {
	Records []DiskUsageRecord `json:"records"`
}

// DiskUsageDeleteRequest는 POST /api/disk-usage/results/delete의 요청이다.
type DiskUsageDeleteRequest struct {
	IDs []string `json:"ids"`
}

// DiskUsageItem은 폴더 안의 항목 하나다.
type DiskUsageItem struct {
	Name string `json:"name"`
	// Type이 small이면 이름을 남기지 않은 작은 파일의 묶음이다(Files개).
	Type  string `json:"type" tstype:"'dir' | 'file' | 'small'"`
	Size  int64  `json:"size"`
	Files int64  `json:"files"`
	Dirs  int64  `json:"dirs"`
	// Delta는 비교 기록과의 차이다. 비교 기록이 없거나 견줄 수 없으면 없다.
	Delta *int64 `json:"delta,omitempty"`
	MTime int64  `json:"mtime,omitempty"`
	UID   uint32 `json:"uid"`
	Owner string `json:"owner,omitempty"`
	// More는 하위 항목이 있는 폴더인지다.
	More bool `json:"more,omitempty"`
	// Unreadable은 읽지 못했거나 일부만 읽은 폴더, Skipped는 세지 않은 폴더(다른 디스크, 다른 사용자의 홈)다.
	Unreadable bool `json:"unreadable,omitempty"`
	Skipped    bool `json:"skipped,omitempty"`
	// BadName은 이름에 쓸 수 없는 글자가 있어 파일 작업을 할 수 없다는 뜻이다.
	BadName bool `json:"badName,omitempty"`
	// Rank는 그 폴더에서 크기순으로 몇 번째인지다(1부터, 묶음은 세지 않고 0). 다르게 정렬해도 그래프와 같은 색을 쓰게 한다.
	Rank int `json:"rank,omitempty"`
}

// 폴더의 하위 항목을 놓는 기준(GET /api/disk-usage/results/{id}/children의 sort). 기본은 크기다.
const (
	DiskUsageSortSize  = "size"
	DiskUsageSortName  = "name"
	DiskUsageSortDelta = "delta"
	DiskUsageSortFiles = "files"
)

// DiskUsageChildren은 폴더 하나의 하위 항목이다(정하지 않으면 큰 것부터).
type DiskUsageChildren struct {
	Dir   string          `json:"dir"`
	Size  int64           `json:"size"`
	Total int             `json:"total"`
	Items []DiskUsageItem `json:"items"`
}

// DiskUsageNode는 트리맵·원형 그래프의 항목이다.
type DiskUsageNode struct {
	Name string `json:"name"`
	// Path는 절대 경로다. 경로로 쓸 수 없는 항목(묶음, 깨진 이름)은 없다.
	Path string `json:"path,omitempty"`
	// Type이 rest면 나머지를 묶은 것이다.
	Type     string          `json:"type" tstype:"'dir' | 'file' | 'small' | 'rest'"`
	Size     int64           `json:"size"`
	Children []DiskUsageNode `json:"children,omitempty" tstype:"DiskUsageNode[]"`
}

// DiskUsageFile은 큰 파일 하나다.
type DiskUsageFile struct {
	Name string `json:"name"`
	// Dir은 파일이 든 폴더의 절대 경로다.
	Dir     string `json:"dir"`
	Size    int64  `json:"size"`
	MTime   int64  `json:"mtime"`
	UID     uint32 `json:"uid"`
	Owner   string `json:"owner,omitempty"`
	BadName bool   `json:"badName,omitempty"`
}

// DiskUsageFiles는 조건에 맞는 파일이다. Total과 Size는 조건에 맞는 모든 파일의 수와 크기다.
type DiskUsageFiles struct {
	Total int             `json:"total"`
	Size  int64           `json:"size"`
	Items []DiskUsageFile `json:"items"`
	// MinSize는 이름을 남기는 파일의 최소 크기다. 이보다 작은 파일은 목록에 없다.
	MinSize int64 `json:"minSize"`
}

// DiskUsageGroup은 파일 종류·확장자·기간·소유자 하나의 합계다.
type DiskUsageGroup struct {
	Size  int64  `json:"size"`
	Files int64  `json:"files"`
	Delta *int64 `json:"delta,omitempty"`
}

// DiskUsageExt는 확장자 하나의 합계다. Ext가 비면 확장자 없음이고, Others가 있으면 나머지 확장자 여럿을 묶은 것이다.
type DiskUsageExt struct {
	Ext            string `json:"ext"`
	Others         int    `json:"others,omitempty"`
	DiskUsageGroup `tstype:",extends"`
}

// DiskUsageKind는 파일 종류 하나다(큰 것부터).
type DiskUsageKind struct {
	Kind           string         `json:"kind" tstype:"'video' | 'image' | 'audio' | 'archive' | 'disk' | 'document' | 'data' | 'code' | 'other'"`
	Exts           []DiskUsageExt `json:"exts"`
	DiskUsageGroup `tstype:",extends"`
}

// DiskUsageOwner는 소유자 하나다(큰 것부터).
type DiskUsageOwner struct {
	UID uint32 `json:"uid"`
	// Name은 계정 이름이다. 없는 계정이면 비어 있다.
	Name string `json:"name,omitempty"`
	// System은 시스템 계정인지다(root, 서비스 계정).
	System         bool `json:"system,omitempty"`
	DiskUsageGroup `tstype:",extends"`
}

// DiskUsageGrowthItem은 늘거나 줄어든 폴더 하나다.
type DiskUsageGrowthItem struct {
	Path string `json:"path"`
	// State가 new면 비교 기록에 없던 폴더, gone이면 지금 기록에 없는 폴더다.
	State  string `json:"state,omitempty" tstype:"'new' | 'gone'"`
	Before int64  `json:"before"`
	After  int64  `json:"after"`
}

// DiskUsageGrowth는 두 기록의 비교다(차이가 큰 폴더부터).
type DiskUsageGrowth struct {
	Base  DiskUsageRecord       `json:"base"`
	Delta int64                 `json:"delta"`
	Items []DiskUsageGrowthItem `json:"items"`
}

// DiskUsageRemovedRequest는 POST /api/disk-usage/results/{id}/removed의 요청이다. 서버가 없어진 것을 확인한 경로만
// 결과에서 뺀다.
type DiskUsageRemovedRequest struct {
	Paths []string `json:"paths"`
	// Action은 없어진 이유다. trash면 휴지통을 비울 때 늘어날 공간으로 센다.
	Action string `json:"action" tstype:"'trash' | 'delete' | 'move'"`
}

// 폴더 보기의 시각화. DiskUsagePrefs.Chart에 들어간다.
const (
	DiskUsageChartOff     = "off"
	DiskUsageChartTreemap = "treemap"
	DiskUsageChartRing    = "ring"
)

// DiskUsagePrefs는 디스크 용량 분석의 보기 설정이다. 정하지 않았으면 트리맵이다.
type DiskUsagePrefs struct {
	Chart string `json:"chart" tstype:"'off' | 'treemap' | 'ring'"`
}

// DiskUsagePrefsRequest는 PUT /api/preferences/disk-usage의 요청 본문이다.
type DiskUsagePrefsRequest struct {
	DiskUsage *DiskUsagePrefs `json:"diskUsage"`
}
