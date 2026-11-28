package jobs

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"maru/backend/internal/api"
)

func composeSteps(labels ...string) []Step {
	out := make([]Step, len(labels))
	for i, l := range labels {
		out[i] = Step{Label: l, Params: json.RawMessage(`{"uuid":"` + l + `"}`), Header: "$ up (" + l + ")\n"}
	}
	return out
}

func (e *env) result(t *testing.T, user, id string) Result {
	t.Helper()
	rs, _ := e.store.LoadResults(user)
	for _, r := range rs {
		if r.ID == id {
			return r
		}
	}
	t.Fatalf("no result %s", id)
	return Result{}
}

func (e *env) output(t *testing.T, id string) string {
	t.Helper()
	out, err := e.m.Output(id, "admin", 0)
	if err != nil {
		t.Fatal(err)
	}
	return out.Text
}

func TestStepsRunInOrder(t *testing.T) {
	e := newEnv(t)
	e.r.startErrs = []error{nil, nil, errors.New("omv refused")}
	id, err := e.m.Start(context.Background(), KindCompose, StartRequest{
		Owner: "admin", SessionKey: "s1", Command: "up", Steps: composeSteps("alpha", "beta", "gamma", "delta"),
	})
	if err != nil {
		t.Fatal(err)
	}
	// 진행 중에는 단계와 명령이 보인다.
	if j := e.m.Tasks("admin"); len(j) != 1 || j[0].Command != "up" || len(j[0].Steps) != 4 ||
		j[0].Steps[0].State != StepRunning || j[0].Steps[1].State != StepPending {
		t.Fatalf("tasks = %+v", j)
	}
	e.r.steps <- step{out: "Container alpha Started\n", pos: 10, outcome: outcome(api.JobSucceeded, "")}
	// 실패한 명령은 OMV에서는 성공으로 끝나고 출력 끝의 표시로만 알 수 있다.
	e.r.steps <- step{out: "Error response from daemon\n\n*** ERROR #1 ***\n\n", pos: 20, outcome: outcome(api.JobSucceeded, "")}
	// gamma는 시작하지 못하고 delta로 넘어간다.
	e.r.steps <- step{out: "Container delta Started\n", pos: 30, outcome: outcome(api.JobSucceeded, "")}
	e.waitFinish(t)

	res := e.result(t, "admin", id)
	if res.State != api.JobFailed || res.Code != api.JobCodeComposeFailed || res.Command != "up" {
		t.Errorf("result = %s %s %q", res.State, res.Code, res.Command)
	}
	states := []string{}
	for _, s := range res.Steps {
		states = append(states, s.State+":"+s.Code)
		if s.Params != nil || s.Header != "" {
			t.Errorf("result step keeps params or header: %+v", s)
		}
	}
	if want := []string{"succeeded:", "failed:compose_failed", "failed:start_failed", "succeeded:"}; !slices.Equal(states, want) {
		t.Errorf("steps = %v, want %v", states, want)
	}
	if ex := res.Steps[1].Exit; ex == nil || *ex != 1 {
		t.Errorf("exit = %v", ex)
	}
	if res.Count == nil || *res.Count != 4 || !slices.Equal(res.Items, []string{"beta", "gamma"}) {
		t.Errorf("summary = %v %v", res.Count, res.Items)
	}
	// 머리 줄은 그 단계의 출력 앞에 있다. 시작하지 못한 단계는 머리 줄도 없다.
	if out := e.output(t, id); out != "$ up (alpha)\nContainer alpha Started\n$ up (beta)\nError response from daemon\n\n*** ERROR #1 ***\n\n$ up (delta)\nContainer delta Started\n" {
		t.Errorf("output = %q", out)
	}
	e.r.mu.Lock()
	launches := slices.Clone(e.r.launches)
	e.r.mu.Unlock()
	params := []string{}
	for _, l := range launches {
		params = append(params, string(l.Params))
		if l.Prefer != "s1" {
			t.Errorf("prefer = %q", l.Prefer)
		}
	}
	if want := []string{`{"uuid":"alpha"}`, `{"uuid":"beta"}`, `{"uuid":"gamma"}`, `{"uuid":"delta"}`}; !slices.Equal(params, want) {
		t.Errorf("launch params = %v", params)
	}
	// 결과 알림은 명령과 실패한 프로젝트를 담는다.
	n := e.m.NoticesFor("admin")
	if len(n) != 1 || n[0].Job == nil || n[0].Job.Command != "up" || n[0].Code != api.NoticeJobFailed ||
		!slices.Equal(n[0].Items, []string{"beta", "gamma"}) {
		t.Errorf("notices = %+v", n)
	}
	j, _ := e.m.Get(id, "admin")
	if len(j.Steps) != 4 || j.Steps[1].ExitCode == nil || *j.Steps[1].ExitCode != 1 || j.Steps[0].StartedAt == "" || j.Steps[2].StartedAt != "" {
		t.Errorf("job steps = %+v", j.Steps)
	}
}

func TestStepsSucceed(t *testing.T) {
	e := newEnv(t)
	id, err := e.m.Start(context.Background(), KindCompose, StartRequest{Owner: "admin", Command: "pull", Steps: composeSteps("alpha", "beta")})
	if err != nil {
		t.Fatal(err)
	}
	// 표시가 출력 중간에 있으면(로그 내용) 실패가 아니다.
	e.r.steps <- step{out: "*** ERROR #2 *** in a log line\nPulled\n", pos: 10, outcome: outcome(api.JobSucceeded, "")}
	e.r.steps <- step{out: "Pulled\n", pos: 20, outcome: outcome(api.JobSucceeded, "")}
	e.waitFinish(t)
	res := e.result(t, "admin", id)
	if res.State != api.JobSucceeded || res.Code != "" || !slices.Equal(res.Items, []string{"alpha", "beta"}) {
		t.Errorf("result = %+v", res)
	}
}

func TestStepWaitsForSession(t *testing.T) {
	e := newEnv(t)
	e.r.startErrs = []error{nil, ErrNoSession}
	id, err := e.m.Start(context.Background(), KindCompose, StartRequest{Owner: "admin", Command: "up", Steps: composeSteps("alpha", "beta")})
	if err != nil {
		t.Fatal(err)
	}
	e.r.steps <- step{out: "a\n", pos: 2, outcome: outcome(api.JobSucceeded, "")}
	// 다음 단계를 시작할 세션이 없으면 기다리고, 그 단계는 아직 시작하지 않은 것으로 보인다.
	waitFor(t, func() bool {
		j := e.m.Tasks("admin")
		return len(j) == 1 && j[0].Waiting && j[0].Steps[1].State == StepPending
	})
	e.m.Offer()
	waitFor(t, func() bool {
		j := e.m.Tasks("admin")
		return len(j) == 1 && !j[0].Waiting && j[0].Steps[1].State == StepRunning
	})
	e.r.steps <- step{out: "b\n", pos: 4, outcome: outcome(api.JobSucceeded, "")}
	e.waitFinish(t)
	if res := e.result(t, "admin", id); res.State != api.JobSucceeded {
		t.Errorf("result = %+v", res)
	}
	e.r.mu.Lock()
	defer e.r.mu.Unlock()
	if len(e.r.launches) != 3 {
		t.Errorf("launches = %d, want 3 (first, refused, retried)", len(e.r.launches))
	}
}

func TestStepsResume(t *testing.T) {
	store := NewMemoryStore()
	now := time.Now().UTC()
	rec := &Record{
		ID: "20261129-100000-0a0b0c0d", Kind: KindCompose, Owner: "admin", Runner: "fake", BootID: "boot-a",
		Handle: json.RawMessage(`{"pos":0}`), StartedAt: now, Command: "down", Current: 1,
		Steps: []Step{
			{Label: "alpha", State: api.JobSucceeded, StartedAt: now, EndedAt: now},
			// 시작을 요청하던 중에 멈췄다. 다시 실행하지 않는다.
			{Label: "beta", Params: json.RawMessage(`{"uuid":"beta"}`), State: StepStarting},
			{Label: "gamma", Params: json.RawMessage(`{"uuid":"gamma"}`), Header: "$ down (gamma)\n", State: StepPending},
		},
	}
	store.SaveCurrent(rec)
	r := newFakeRunner()
	finished := make(chan struct{}, 2)
	m := New(Config{Store: store, BootID: func() string { return "boot-a" }, OnFinish: func() { finished <- struct{}{} }})
	m.Register(r)
	defer m.Close()
	m.Resume()
	r.steps <- step{out: "Container gamma Removed\n", pos: 5, outcome: outcome(api.JobSucceeded, "")}
	select {
	case <-finished:
	case <-time.After(5 * time.Second):
		t.Fatal("job did not finish")
	}
	rs, _ := store.LoadResults("admin")
	if len(rs) != 1 || rs[0].State != api.JobUnknown || rs[0].Code != api.JobCodeLost {
		t.Fatalf("results = %+v", rs)
	}
	if s := rs[0].Steps; s[1].State != api.JobUnknown || s[2].State != api.JobSucceeded {
		t.Errorf("steps = %+v", s)
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.launches) != 1 || string(r.launches[0].Params) != `{"uuid":"gamma"}` {
		t.Errorf("launches = %+v", r.launches)
	}
}

func TestStepsRebootSkipsRest(t *testing.T) {
	store := NewMemoryStore()
	now := time.Now().UTC()
	store.SaveCurrent(&Record{
		ID: "20261129-100000-0a0b0c0e", Kind: KindCompose, Owner: "admin", Runner: "fake", BootID: "boot-a",
		Handle: json.RawMessage(`{"pos":0}`), StartedAt: now, Command: "pull",
		Steps: []Step{
			{Label: "alpha", State: StepRunning, StartedAt: now},
			{Label: "beta", State: StepPending},
		},
	})
	finished := make(chan struct{}, 2)
	m := New(Config{Store: store, BootID: func() string { return "boot-b" }, OnFinish: func() { finished <- struct{}{} }})
	m.Register(newFakeRunner())
	defer m.Close()
	m.Resume()
	<-finished
	rs, _ := store.LoadResults("admin")
	if len(rs) != 1 || rs[0].State != api.JobUnknown || rs[0].Code != api.JobCodeReboot {
		t.Fatalf("results = %+v", rs)
	}
	if s := rs[0].Steps; s[0].State != api.JobUnknown || s[0].Code != api.JobCodeReboot || s[1].State != api.JobStepSkipped {
		t.Errorf("steps = %+v", s)
	}
}

func TestStartRejectsBadSteps(t *testing.T) {
	e := newEnv(t)
	for _, steps := range [][]Step{
		{{Label: ""}},
		{{Label: strings.Repeat("x", maxStepLabel+1)}},
		make([]Step, maxSteps+1),
	} {
		if _, err := e.m.Start(context.Background(), KindCompose, StartRequest{Owner: "admin", Steps: steps}); !errors.Is(err, errBadSteps) {
			t.Errorf("err = %v", err)
		}
	}
	if e.m.Busy() {
		t.Error("busy after refusal")
	}
}
