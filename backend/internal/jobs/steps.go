package jobs

import (
	"errors"
	"fmt"
	"log"
	"slices"
	"strconv"
	"time"
	"unicode/utf8"

	"maru/backend/internal/api"
)

const (
	// MaxSteps는 작업 하나의 단계 상한이다(compose 프로젝트를 모두 골라도 넘지 않게 넉넉히). 단계를 만드는 애드온이
	// 넘지 않게 먼저 거른다.
	MaxSteps = 200
	// MaxStepLabel·MaxStepHeader는 단계 이름과 머리 줄의 바이트 상한이다.
	MaxStepLabel  = 128
	MaxStepHeader = 512
	// markerTail은 실패 표시를 찾으려고 읽는 단계 출력 끝의 길이다. 표시는 출력의 마지막 줄이다.
	markerTail = 256
	// stepRetry는 다음 단계를 시작할 관리자 세션이 없을 때 다시 보는 간격이다(관리자 요청이 오면 바로 본다).
	stepRetry = 30 * time.Second
)

// errBadSteps는 StartRequest.Steps가 형식에 맞지 않는다는 뜻이다(프로그래밍 오류).
var errBadSteps = errors.New("jobs: invalid steps")

// newSteps는 요청의 단계를 검사해 진행 기록에 넣을 복사본을 만든다. 모두 pending이다.
func newSteps(in []Step) ([]Step, error) {
	if len(in) == 0 {
		return nil, nil
	}
	if len(in) > MaxSteps {
		return nil, fmt.Errorf("%w: %d steps", errBadSteps, len(in))
	}
	out := make([]Step, len(in))
	for i, s := range in {
		if s.Label == "" || len(s.Label) > MaxStepLabel || !utf8.ValidString(s.Label) ||
			len(s.Header) > MaxStepHeader || !utf8.ValidString(s.Header) {
			return nil, fmt.Errorf("%w: step %d", errBadSteps, i)
		}
		out[i] = Step{Label: s.Label, Params: slices.Clone(s.Params), Header: s.Header, State: StepPending}
	}
	return out, nil
}

// currentStep은 지금 단계다. 단계가 없거나 모두 지났으면 nil이다.
func (a *activeJob) currentStep() *Step {
	if a.rec.Current < 0 || a.rec.Current >= len(a.rec.Steps) {
		return nil
	}
	return &a.rec.Steps[a.rec.Current]
}

// appendLocked는 Runner가 읽지 않은 출력(단계 머리 줄)을 붙인다. 이어 읽을 자리는 그대로다. m.mu를 쥔 채로 부른다.
func (a *activeJob) appendLocked(b []byte) {
	if err := a.m.store.AppendOutput(a.rec.ID, b); err != nil {
		log.Printf("jobs: %s: append output: %v", a.rec.ID, err)
		a.rec.Output.Incomplete = true
		return
	}
	a.rec.Output.End += int64(len(b))
	if line := lastLine(b); line != "" {
		a.lastLine = line
	}
}

// nextStep은 아직 시작하지 않은 다음 단계를 시작하고 그 감시 대상을 돌려준다. 남은 단계가 없으면 작업을 끝내고 false,
// 서비스가 멈추면 기록을 남기고 false다. 단계를 시작하지 못하면(OMV 거절) 그 단계를 실패로 두고 다음 단계로 간다.
// 시작할 관리자 세션이 없으면 생길 때까지 기다린다(그동안 OMV 쪽에서 도는 단계는 없다).
func (m *Manager) nextStep(a *activeJob, r Runner) (WatchJob, bool) {
	for {
		m.mu.Lock()
		st := a.currentStep()
		if st == nil {
			m.mu.Unlock()
			m.finish(a, Outcome{State: api.JobSucceeded})
			return WatchJob{}, false
		}
		i := a.rec.Current
		st.State = StepStarting
		params := slices.Clone(st.Params)
		// 시작을 요청하기 전에 남긴다. 요청 중에 멈추면 다시 시작한 뒤 이 단계를 모름으로 둔다(두 번 실행하지 않게).
		m.checkpointLocked(a)
		m.mu.Unlock()

		handle, err := r.Start(m.ctx, a.rec.Kind, Launch{Params: params, Prefer: a.prefer})

		m.mu.Lock()
		st = &a.rec.Steps[i]
		now := m.now().UTC()
		switch {
		case errors.Is(err, ErrNoSession):
			// OMV를 부르지 않았으므로 다시 시작해도 된다.
			st.State = StepPending
			m.checkpointLocked(a)
			m.mu.Unlock()
			a.Waiting(true)
			if !m.sleep(stepRetry) {
				return WatchJob{}, false
			}
			continue
		case err != nil && m.ctx.Err() != nil:
			// 멈추는 중이라 시작했는지 알 수 없다. starting으로 남겨 다시 시작한 뒤 모름으로 둔다.
			m.checkpointLocked(a)
			m.mu.Unlock()
			return WatchJob{}, false
		case err != nil:
			log.Printf("jobs: %s: step %d (%q) did not start: %v", a.rec.ID, i, st.Label, err)
			st.State, st.Code, st.EndedAt = api.JobFailed, api.JobCodeStartFailed, now
			a.rec.Current++
			m.checkpointLocked(a)
			m.mu.Unlock()
			continue
		}
		st.State, st.StartedAt, st.OutputFrom = StepRunning, now, a.rec.Output.End
		a.rec.Handle = slices.Clone(handle)
		if st.Header != "" {
			a.appendLocked([]byte(st.Header))
		}
		m.checkpointLocked(a)
		job := WatchJob{ID: a.rec.ID, Kind: a.rec.Kind, Handle: slices.Clone(handle), StartedAt: now, Prefer: a.prefer}
		m.mu.Unlock()
		a.Waiting(false)
		log.Printf("jobs: %s: step %d/%d (%q) started", a.rec.ID, i+1, len(a.rec.Steps), st.Label)
		return job, true
	}
}

// sleep은 d만큼 또는 관리자 요청 신호(Offer)까지 기다린다. 서비스가 멈추면 false다.
func (m *Manager) sleep(d time.Duration) bool {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-m.ctx.Done():
		return false
	case <-t.C:
	case <-m.offers:
	}
	return true
}

// endStep은 지금 단계를 Watch의 결과로 끝내고 다음 단계로 넘어간다.
func (m *Manager) endStep(a *activeJob, out Outcome) {
	m.mu.Lock()
	defer m.mu.Unlock()
	st := a.currentStep()
	if st == nil {
		return
	}
	out = m.markOutcomeLocked(a, out, st.OutputFrom)
	st.State, st.Code, st.EndedAt = out.State, out.Code, m.now().UTC()
	st.Exit = out.exit
	if out.Incomplete {
		a.rec.Output.Incomplete = true
	}
	a.rec.Current++
	m.checkpointLocked(a)
}

// markOutcome은 성공한 Watch 결과에 그 종류의 실패 표시(KindSpec.FailMarker)가 있으면 실패로 바꾼다. from은 볼 출력의
// 시작(논리 위치)이다.
func (m *Manager) markOutcome(a *activeJob, out Outcome, from int64) Outcome {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.markOutcomeLocked(a, out, from)
}

func (m *Manager) markOutcomeLocked(a *activeJob, out Outcome, from int64) Outcome {
	spec := Kinds[a.rec.Kind]
	if out.State != api.JobSucceeded || spec.FailMarker == nil {
		return out
	}
	end := a.rec.Output.End
	start := max(from, a.rec.Output.Start, end-markerTail)
	if end <= start {
		return out
	}
	b, err := m.store.ReadOutput(a.rec.ID, start-a.rec.Output.Start, int(end-start))
	if err != nil {
		log.Printf("jobs: %s: read output tail: %v", a.rec.ID, err)
		return out
	}
	mm := spec.FailMarker.FindSubmatch(b)
	if mm == nil {
		return out
	}
	exit := -1
	if len(mm) > 1 {
		if n, err := strconv.Atoi(string(mm[1])); err == nil {
			exit = n
		}
	}
	out.State, out.Code, out.exit = api.JobFailed, spec.FailCode, &exit
	return out
}

// closeSteps는 끝나지 않은 단계를 작업의 결과로 닫는다(다시 시작한 뒤의 재부팅·Runner 없음). 돌던 단계는 그 결과,
// 시작하지 않은 단계는 skipped다.
func (a *activeJob) closeSteps(out Outcome, now time.Time) {
	for i := range a.rec.Steps {
		st := &a.rec.Steps[i]
		switch st.State {
		case StepPending:
			st.State = api.JobStepSkipped
		case StepStarting, StepRunning:
			st.State, st.Code, st.EndedAt = out.State, out.Code, now
			if st.State == api.JobSucceeded || st.State == "" {
				st.State, st.Code = api.JobUnknown, api.JobCodeLost
			}
		}
	}
}

// stepsOutcome은 단계 결과를 합친 작업 결과다. 실패한 단계가 있으면 실패(첫 실패의 코드), 모름이 있으면 모름, 아니면
// 성공이다. 건너뛴 단계는 작업을 멈춘 이유(out)를 따른다.
func (a *activeJob) stepsOutcome(out Outcome) Outcome {
	res := Outcome{State: api.JobSucceeded, Incomplete: out.Incomplete || a.rec.Output.Incomplete}
	skipped := false
	for _, s := range a.rec.Steps {
		switch s.State {
		case api.JobFailed:
			if res.State != api.JobFailed {
				res.State, res.Code = api.JobFailed, s.Code
			}
		case api.JobUnknown:
			if res.State == api.JobSucceeded {
				res.State, res.Code = api.JobUnknown, s.Code
			}
		case api.JobStepSkipped:
			skipped = true
		}
	}
	if skipped && res.State == api.JobSucceeded {
		res.State, res.Code = api.JobUnknown, out.Code
		if res.Code == "" {
			res.Code = api.JobCodeLost
		}
	}
	return res
}

// resultSteps는 결과에 남길 단계다(파라미터·머리 줄 없음).
func resultSteps(steps []Step) []Step {
	out := make([]Step, len(steps))
	for i, s := range steps {
		s.Params, s.Header = nil, ""
		if s.Exit != nil {
			e := *s.Exit
			s.Exit = &e
		}
		out[i] = s
	}
	return out
}

// stepSummary는 단계가 여럿인 작업의 요약이다. Count는 단계 수, Items는 실패했거나 결과를 모르는 단계 이름(작업이
// 성공했으면 모든 단계 이름)이다.
func stepSummary(steps []Step, state string) (*int, []string) {
	count := len(steps)
	var names []string
	for _, s := range steps {
		if state == api.JobSucceeded || (s.State != api.JobSucceeded && s.State != api.JobStepSkipped) {
			names = append(names, s.Label)
		}
	}
	if len(names) > maxSummaryItems {
		names = names[:maxSummaryItems]
	}
	return &count, names
}

// stepViews는 API의 단계 목록이다. 시작을 요청하는 중인 단계는 running으로 보인다.
func stepViews(steps []Step) []api.JobStep {
	if len(steps) == 0 {
		return nil
	}
	out := make([]api.JobStep, len(steps))
	for i, s := range steps {
		v := api.JobStep{Label: s.Label, State: s.State, Code: s.Code, StartedAt: formatTime(s.StartedAt), EndedAt: formatTime(s.EndedAt)}
		if s.State == StepStarting {
			v.State = StepRunning
		}
		if s.Exit != nil {
			e := *s.Exit
			v.ExitCode = &e
		}
		out[i] = v
	}
	return out
}
