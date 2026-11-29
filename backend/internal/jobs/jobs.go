// Package jobs는 서버 백그라운드 작업(시스템 업데이트의 확인·설치, 컨테이너 관리자의 compose 명령)을 기록하고 끝까지 지켜본다.
//
// 브라우저 없이 서버에서 끝까지 도는 작업만 다룬다. 작업을 실제로 시작하고 진행을 읽는 일은 Runner가 한다(지금은
// OMV 세션으로 Exec.getOutput을 읽는 omvjob). 이 패키지는 실행 방식과 무관하게 진행 기록(재시작해도 이어 간다),
// 출력, 사용자별 결과와 결과 알림을 다룬다. 기록에 Runner 이름과 불투명한 handle을 두므로, 나중에 root 서비스가
// 작업을 실행하고 상태 파일을 쓰는 방식은 Runner 하나를 더하는 일이다.
//
// 작업은 한 번에 하나다(종류와 사용자에 상관없이). apt 작업끼리는 apt·dpkg 잠금을 함께 쓰고, apt 설치는 docker 패키지를
// 올리며 dockerd를 다시 시작하므로 compose 명령과도 겹치지 않게 한다.
//
// 작업은 단계 여러 개를 차례로 실행할 수 있다(compose 프로젝트마다 OMV 백그라운드 작업 하나). 단계마다 결과를 남기고,
// 앞 단계가 실패해도 다음 단계로 간다(워크벤치의 여러 파일 올리기와 같다).
package jobs

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"regexp"
	"time"

	"maru/backend/internal/addons"
	"maru/backend/internal/api"
)

// Kind는 작업 종류다(api.JobAptUpdate 등).
type Kind string

const (
	KindAptUpdate  Kind = api.JobAptUpdate
	KindAptUpgrade Kind = api.JobAptUpgrade
	KindCompose    Kind = api.JobCompose
	KindImagePull  Kind = api.JobImagePull
)

// OMVMethod는 작업을 시작하는 OMV RPC다.
type OMVMethod struct{ Service, Method string }

// KindSpec은 작업 종류 하나의 설정이다. 새 종류는 Kinds에 한 줄 더한다(문구는 프론트).
type KindSpec struct {
	// Addon은 작업을 시작하는 애드온이다. 감시자의 OMV 호출은 그 애드온의 RPC 허용 목록을 따른다.
	Addon string
	// OMV는 OMV 세션으로 시작할 때 부르는 메서드다.
	OMV OMVMethod
	// MaxRun은 OMV가 계속 실행 중이라고 답해도 결과를 모름으로 보는 시간이다(멈춘 작업 대비). 단계가 여럿이면 단계마다다.
	MaxRun time.Duration
	// AptIndex면 업데이트 목록을 쓴다: 시작할 때 목록을 기록해 설치 요약을 만들고, 상태 파일이 사라졌을 때 목록이 다시
	// 만들어졌는지로 작업이 끝까지 돌았는지 가늠한다.
	AptIndex bool
	// ExecFailCode는 OMV가 작업의 명령 실행 실패("Failed to execute command")를 알렸을 때의 결과 코드다.
	// 비어 있으면 api.JobCodeFailed다.
	ExecFailCode string
	// ExecFailPrefixes는 ExecFailCode로 볼 OMV 오류 문구의 앞부분이다("Failed to execute command" 밖에). 메서드가 명령
	// 실패를 자기 문구로 알릴 때 쓴다. OMV가 문구를 번역해 맞지 않으면 모르는 오류(api.JobCodeFailed)가 된다.
	ExecFailPrefixes []string
	// FailMarker가 있으면 단계가 끝났을 때 그 단계 출력의 끝에서 이 패턴을 찾아 실패로 본다. 첫 묶음은 종료 코드다.
	// OMV 백그라운드 작업은 성공으로 끝나고 명령의 실패를 출력으로만 알리는 메서드(Compose.doCommand)에 쓴다.
	FailMarker *regexp.Regexp
	// FailCode는 FailMarker로 실패한 작업의 결과 코드다.
	FailCode string
}

// ComposeFailMarker는 Compose.doCommand·doCommandList가 명령이 0이 아닌 종료 코드로 끝났을 때 출력 끝에 붙이는 줄이다
// (compose.inc: PHP_EOL x2 . '*** ERROR #' . $exitStatus . ' ***' . PHP_EOL x2). 첫 묶음은 종료 코드다. 결과를 바로 읽는
// 컨테이너 관리자의 조작(파일 검사, 로그)도 이 패턴으로 실패를 가린다.
var ComposeFailMarker = regexp.MustCompile(`\*\*\* ERROR #(-?[0-9]+) \*\*\*\s*$`)

// Kinds는 작업 종류 표다.
var Kinds = map[Kind]KindSpec{
	KindAptUpdate:  {Addon: "packages", OMV: OMVMethod{"Apt", "update"}, MaxRun: 30 * time.Minute, AptIndex: true, ExecFailCode: api.JobCodeAptFailed},
	KindAptUpgrade: {Addon: "packages", OMV: OMVMethod{"Apt", "upgrade"}, MaxRun: 4 * time.Hour, AptIndex: true, ExecFailCode: api.JobCodeAptFailed},
	// compose 명령은 프로젝트마다 Compose.doCommand 단계 하나다. 이미지 받기·빌드는 오래 걸릴 수 있다.
	KindCompose: {Addon: "container-manager", OMV: OMVMethod{"Compose", "doCommand"}, MaxRun: 2 * time.Hour,
		FailMarker: ComposeFailMarker, FailCode: api.JobCodeComposeFailed},
	// 이미지 받기는 이미지마다 Compose.doDockerImageCmd(pull) 단계 하나다. 받지 못하면 OMV가 "Failed to pull: <참조>"로
	// 알린다(옛 플러그인은 명령 실행 실패 문구).
	KindImagePull: {Addon: "container-manager", OMV: OMVMethod{"Compose", "doDockerImageCmd"}, MaxRun: 2 * time.Hour,
		ExecFailCode: api.JobCodeImagePullFailed, ExecFailPrefixes: []string{ImagePullFailPrefix}},
}

// ImagePullFailPrefix는 Compose.doDockerImageCmd가 받지 못한 이미지를 알리는 오류 문구의 앞부분이다
// (compose.inc: gettext("Failed to pull: %s")).
const ImagePullFailPrefix = "Failed to pull: "

// 단계 상태. Step.State에 들어간다. 끝난 상태는 api.JobSucceeded·JobFailed·JobUnknown과 같다.
const (
	// StepPending은 아직 시작하지 않은 단계다.
	StepPending = "pending"
	// StepStarting은 OMV에 시작을 요청하는 중인 단계다. 이 상태로 멈췄다면 시작했는지 알 수 없다.
	StepStarting = "starting"
	// StepRunning은 OMV에서 돌고 있는 단계다.
	StepRunning = "running"
)

// Step은 작업의 단계 하나다(진행 기록과 결과에 남는다).
type Step struct {
	// Label은 화면에 보일 이름이다(compose 프로젝트 이름).
	Label string `json:"label"`
	// Params는 단계를 시작하는 OMV 메서드의 파라미터다. 애드온이 검사한 값으로 만들었다. 결과에는 남기지 않는다.
	Params json.RawMessage `json:"params,omitempty"`
	// Header는 단계를 시작하기 전에 출력에 붙이는 줄이다. 결과에는 남기지 않는다.
	Header string `json:"header,omitempty"`
	State  string `json:"state"`
	Code   string `json:"code,omitempty"`
	// Exit는 FailMarker에서 읽은 종료 코드다(실패한 단계만).
	Exit      *int      `json:"exit,omitempty"`
	StartedAt time.Time `json:"startedAt,omitzero"`
	EndedAt   time.Time `json:"endedAt,omitzero"`
	// OutputFrom은 이 단계의 출력이 시작하는 논리 위치다. 실패 표시는 이 뒤에서만 찾는다.
	OutputFrom int64 `json:"outputFrom"`
}

// ended는 단계가 끝났는지다.
func (s Step) ended() bool {
	return s.State != StepPending && s.State != StepStarting && s.State != StepRunning
}

// OutputRange는 저장한 출력의 논리 위치다. 출력 파일에는 [Start, End) 바이트가 있다. 상한을 넘어 앞을 버리면
// Start가 커진다. API 위치(JobOutput.From·Next)는 이 논리 위치라 버려도 브라우저의 커서가 유지된다.
type OutputRange struct {
	Start int64 `json:"start"`
	End   int64 `json:"end"`
	// Truncated면 상한 때문에 앞부분을 버렸다.
	Truncated bool `json:"truncated,omitempty"`
	// Incomplete면 끝부분을 읽지 못했다(다른 곳에서 먼저 읽음).
	Incomplete bool `json:"incomplete,omitempty"`
}

// Record는 진행 중인 작업의 기록이다(상태 디렉터리의 jobs/current.json). 세션 ID는 넣지 않는다.
type Record struct {
	ID    string `json:"id"`
	Kind  Kind   `json:"kind"`
	Owner string `json:"owner"`
	// Runner는 작업을 시작한 Runner의 이름이다. 다시 시작한 뒤 같은 Runner가 이어 지켜본다.
	Runner string `json:"runner"`
	// Handle은 Runner가 이어 읽을 자리(예: OMV 상태 파일 이름과 위치)다. 이 패키지는 내용을 모른다.
	Handle json.RawMessage `json:"handle"`
	// BootID는 시작할 때의 부트 id다. 다르면 작업 중에 다시 시작된 것이다.
	BootID    string      `json:"bootId,omitempty"`
	StartedAt time.Time   `json:"startedAt"`
	Output    OutputRange `json:"output"`
	// Before는 시작할 때 업데이트 목록의 "이름@버전"이다. 설치 결과 요약에 쓴다.
	Before []string `json:"before,omitempty"`
	// Command는 작업 종류 안의 명령이다(compose의 up, pull 등). 화면이 문구를 고르는 데 쓴다.
	Command string `json:"command,omitempty"`
	// Steps는 차례로 실행하는 단계다. 없으면 파라미터 없는 단계 하나짜리 작업이다(시스템 업데이트).
	Steps []Step `json:"steps,omitempty"`
	// Current는 지금 단계의 번호다(Steps가 있을 때만).
	Current int `json:"current,omitempty"`
}

// Result는 끝난 작업이다(상태 디렉터리의 jobs/results/<사용자>.json, 시작한 사용자별).
type Result struct {
	ID        string      `json:"id"`
	Kind      Kind        `json:"kind"`
	Owner     string      `json:"owner"`
	Runner    string      `json:"runner"`
	State     string      `json:"state"`
	Code      string      `json:"code,omitempty"`
	StartedAt time.Time   `json:"startedAt"`
	EndedAt   time.Time   `json:"endedAt"`
	Output    OutputRange `json:"output"`
	Count     *int        `json:"count,omitempty"`
	Items     []string    `json:"items,omitempty"`
	// Dismissed면 사용자가 결과 알림을 지웠다. 결과 목록에는 정리될 때까지 남는다.
	Dismissed bool   `json:"dismissed,omitempty"`
	Command   string `json:"command,omitempty"`
	// Steps는 단계별 결과다(Params·Header 없음).
	Steps []Step `json:"steps,omitempty"`
}

// StartRequest는 작업을 시작하는 요청이다.
type StartRequest struct {
	// Owner는 시작한 사용자다. 결과를 이 사용자에게 남긴다.
	Owner string
	// SessionKey는 시작한 대시보드 세션이다(메모리에만, 감시자가 먼저 쓸 세션). 저장하지 않는다.
	SessionKey string
	// RPC는 시작한 세션의 OMV 호출기다(그 애드온의 쓰기를 부를 수 있다).
	RPC addons.RPCCaller
	// Command는 작업 종류 안의 명령이다(Record.Command).
	Command string
	// Steps는 차례로 실행할 단계다(Label, Params, Header만 본다). 비어 있으면 파라미터 없는 단계 하나다.
	Steps []Step
}

// Launch는 Runner가 OMV 작업 하나(단계 하나)를 시작하는 입력이다.
type Launch struct {
	// Params는 OMV 메서드의 파라미터다. nil이면 보내지 않는다.
	Params json.RawMessage
	// RPC는 시작할 세션의 호출기다. nil이면(두 번째 단계부터) Runner가 쓸 수 있는 관리자 세션을 Prefer부터 고른다.
	RPC addons.RPCCaller
	// Prefer는 먼저 쓸 대시보드 세션이다(작업을 시작한 세션).
	Prefer string
}

// Runner는 작업을 실제로 시작하고 끝까지 읽는다.
type Runner interface {
	// Name은 기록에 남는 이름이다. 바꾸지 않는다.
	Name() string
	// Start는 작업(단계 하나)을 시작하고 이어 읽을 자리를 돌려준다. 응답을 잃어도 다시 시도하지 않는다(작업이 둘 생길 수
	// 있다). 시작하지 않고 거절했으면 ErrLocked·ErrConfigDirty·ErrNoSession 또는 그 밖의 오류다.
	Start(ctx context.Context, kind Kind, l Launch) (json.RawMessage, error)
	// Watch는 작업이 끝나거나 ctx가 끝날 때까지 출력을 읽어 sink에 넘긴다.
	Watch(ctx context.Context, job WatchJob, sink Sink) Outcome
}

// WatchJob은 Runner가 지켜볼 작업(단계가 여럿이면 지금 단계)이다.
type WatchJob struct {
	ID     string
	Kind   Kind
	Handle json.RawMessage
	// StartedAt은 작업(단계가 여럿이면 지금 단계)을 시작한 시각이다. KindSpec.MaxRun의 기준이다.
	StartedAt time.Time
	// Prefer는 먼저 쓸 대시보드 세션이다(시작한 세션, 다시 시작한 뒤에는 비어 있다).
	Prefer string
}

// Sink는 Runner가 진행을 알리는 곳이다.
type Sink interface {
	// Output은 새 출력과 그 뒤에 이어 읽을 자리를 함께 받는다(둘이 늘 같이 저장된다). chunk는 비어 있을 수 있다.
	Output(chunk []byte, handle json.RawMessage)
	// Waiting은 출력을 읽을 수단(관리자 세션)이 없어 기다리는지 알린다.
	Waiting(waiting bool)
	// Offers는 읽을 수단이 새로 생겼을 수 있을 때(관리자 요청) 신호를 받는 채널이다.
	Offers() <-chan struct{}
}

// Outcome은 Watch의 결과다. State가 비어 있으면 끝나지 않고 멈췄다(ctx 끝남).
type Outcome struct {
	State string
	Code  string
	// Incomplete면 끝부분 출력을 읽지 못했다.
	Incomplete bool
	// exit는 실패 표시(KindSpec.FailMarker)에서 읽은 종료 코드다. Manager만 채운다.
	exit *int
}

// Store는 작업 기록·결과·출력을 저장한다. prefs.FileStore(상태 디렉터리)와 MemoryStore가 구현한다.
type Store interface {
	// LoadCurrent는 진행 중 기록이다. 없으면 nil이다.
	LoadCurrent() (*Record, error)
	// SaveCurrent는 진행 중 기록을 바꾼다. nil이면 지운다.
	SaveCurrent(r *Record) error
	// LoadResults는 user의 결과다(최신 순). 없으면 빈 목록이다.
	LoadResults(user string) ([]Result, error)
	SaveResults(user string, rs []Result) error
	// AppendOutput은 작업 id의 출력 파일 끝에 b를 붙인다.
	AppendOutput(id string, b []byte) error
	// ReadOutput은 출력 파일의 off(파일 안 위치)부터 n바이트까지 읽는다.
	ReadOutput(id string, off int64, n int) ([]byte, error)
	// TruncateOutput은 출력 파일을 size바이트로 자른다(기록보다 긴 부분, 다시 받을 출력).
	TruncateOutput(id string, size int64) error
	// DropOutputHead는 출력 파일의 뒤 keep바이트 정도(줄 경계부터)만 남기고 버린 바이트 수를 돌려준다.
	DropOutputHead(id string, keep int64) (int64, error)
	DeleteOutput(id string) error
	// PruneOutputs는 before보다 오래된 출력 파일을 지운다(keep은 남긴다). 결과보다 오래 남은 파일을 정리한다.
	PruneOutputs(before time.Time, keep string) error
}

var (
	// ErrBusy는 작업이 이미 진행 중이라는 뜻이다.
	ErrBusy = errors.New("jobs: a job is already running")
	// ErrLocked는 다른 프로세스가 apt·dpkg 잠금을 쥐고 있어 OMV가 시작하지 않았다는 뜻이다.
	ErrLocked = errors.New("jobs: package database is locked")
	// ErrConfigDirty는 OMV에 적용하지 않은 apt 설정 변경이 있어 시작하지 않았다는 뜻이다.
	ErrConfigDirty = errors.New("jobs: configuration changes are pending")
	// ErrUnknownKind는 모르는 작업 종류다.
	ErrUnknownKind = errors.New("jobs: unknown job kind")
	// ErrNotFound는 그 작업(또는 지울 수 있는 결과 알림)이 없다는 뜻이다.
	ErrNotFound = errors.New("jobs: not found")
	// ErrNoRunner는 등록된 Runner가 없다는 뜻이다.
	ErrNoRunner = errors.New("jobs: no runner")
	// ErrNoSession은 다음 단계를 시작할 관리자 세션이 없다는 뜻이다(OMV를 부르지 않았다). 세션이 생기면 다시 시도한다.
	ErrNoSession = errors.New("jobs: no administrator session to start the next step")
)

// idPattern은 작업 id 형식이다(UTC 시작 시각 + 무작위). 파일 이름과 알림 id에 그대로 쓴다.
var idPattern = regexp.MustCompile(`^[0-9]{8}-[0-9]{6}-[0-9a-f]{8}$`)

// ValidID는 작업 id 형식이 맞는지다.
func ValidID(id string) bool { return idPattern.MatchString(id) }

func newID(now time.Time) string {
	b := make([]byte, 4)
	rand.Read(b)
	return now.UTC().Format("20060102-150405") + "-" + hex.EncodeToString(b)
}

// NoticeID는 작업 결과 알림의 id다.
func NoticeID(jobID string) string { return "job-" + jobID }
