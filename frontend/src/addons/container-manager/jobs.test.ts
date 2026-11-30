import { describe, expect, it } from 'vitest'
import type { Job, JobsResponse, Notice } from '../../api/types.gen'
import { serverText } from '../../notifications/messages'
import {
  COMPOSE_COMMANDS,
  JOB_WATCH_START,
  composeJobHeading,
  composeVerb,
  isComposeCommand,
  latestEndedManagerJob,
  managerJobReason,
  managerJobs,
  pickManagerJob,
  stepProgress,
  watchJobs,
} from './jobs'

const notice = (over: Partial<Notice>): Notice => ({
  id: 'job-20261129-101500-1a2b3c4d',
  revision: 'r',
  level: 'success',
  code: 'jobSucceeded',
  since: '2026-11-29T10:20:00Z',
  ...over,
})

describe('compose 작업 문구', () => {
  it('명령은 문구 묶음으로 줄이고, 모르는 명령은 올리기로 본다', () => {
    expect(composeVerb('down-orphans')).toBe('down')
    expect(composeVerb('build-nocache')).toBe('build')
    expect(composeVerb('restart')).toBe('restart')
    expect(composeVerb(undefined)).toBe('up')
    expect(composeVerb('toString')).toBe('up')
    expect(isComposeCommand('toString')).toBe(false)
    expect(Object.keys(COMPOSE_COMMANDS)).toContain('pull')
  })

  it('머리말은 명령과 상태로 고른다', () => {
    expect(composeJobHeading({ command: 'pull', state: 'running' })).toBe('containerManager.job.pull.running')
    expect(composeJobHeading({ command: 'up-orphans', state: 'failed' })).toBe('containerManager.job.up.failed')
  })

  it('stepProgress는 진행 중인 단계의 번호와 이름이다', () => {
    expect(
      stepProgress({
        steps: [
          { label: 'alpha', state: 'succeeded' },
          { label: 'beta', state: 'running' },
          { label: 'gamma', state: 'pending' },
        ],
      }),
    ).toEqual({ n: 2, total: 3, label: 'beta' })
    expect(stepProgress({ steps: [{ label: 'alpha', state: 'succeeded' }] })).toBeNull()
    expect(stepProgress({})).toBeNull()
  })

  it('결과 알림은 성공이면 프로젝트 이름, 실패면 실패한 프로젝트와 전체 수다', () => {
    const job = { id: '20261129-101500-1a2b3c4d', kind: 'compose' as const, command: 'pull' }
    expect(serverText(notice({ job: { ...job, state: 'succeeded' }, count: 2, items: ['alpha', 'beta'] }))).toEqual({
      title: 'containerManager.job.pull.succeeded',
      body: 'notifications.server.jobs.compose.succeeded',
      params: { names: 'alpha, beta' },
    })
    expect(
      serverText(
        notice({
          code: 'jobFailed',
          level: 'error',
          job: { ...job, state: 'failed', code: 'compose_failed' },
          count: 3,
          items: ['beta'],
        }),
      ),
    ).toEqual({
      title: 'containerManager.job.pull.failed',
      body: 'notifications.server.jobs.compose.failed',
      params: { names: 'beta', count: 3 },
    })
    expect(
      serverText(notice({ code: 'jobUnknown', level: 'warning', job: { ...job, state: 'unknown', code: 'job_reboot' } })),
    ).toEqual({ title: 'containerManager.job.pull.unknown', body: 'notifications.server.jobs.code.jobReboot', params: {} })
  })
})

const job = (over: Partial<Job>): Job => ({
  id: 'j',
  kind: 'compose',
  state: 'succeeded',
  owner: 'admin',
  mine: true,
  startedAt: '2026-11-30T10:00:00Z',
  outputEnd: 0,
  ...over,
})

describe('컨테이너 관리자의 작업', () => {
  it('compose 명령과 이미지 받기를 이 창의 작업으로, 시스템 업데이트를 다른 작업으로 나눈다', () => {
    const pull = job({ id: 'pull', kind: 'image-pull', state: 'running' })
    const jobs: JobsResponse = {
      current: pull,
      last: job({ id: 'apt', kind: 'apt-update', endedAt: '2026-11-30T09:00:00Z' }),
      recent: [job({ id: 'up', endedAt: '2026-11-30T08:00:00Z' })],
    }
    expect(managerJobs(jobs)).toEqual({ current: pull, other: null, recent: [jobs.recent[0]] })
    const apt = job({ id: 'apt2', kind: 'apt-upgrade', state: 'running' })
    expect(managerJobs({ current: apt, recent: [] })).toEqual({ current: null, other: apt, recent: [] })
    expect(pickManagerJob(jobs, null)).toBe(pull)
    expect(pickManagerJob(jobs, 'up')).toBe(jobs.recent[0])
    const ended = [
      job({ id: 'a', endedAt: '2026-11-30T08:00:00Z' }),
      job({ id: 'b', kind: 'image-pull', endedAt: '2026-11-30T09:00:00Z' }),
    ]
    expect(pickManagerJob({ recent: ended }, 'apt')?.id).toBe('b')
  })

  it('latestEndedManagerJob은 가장 최근에 끝난 이 창의 작업이다', () => {
    expect(latestEndedManagerJob(null)).toBeNull()
    expect(latestEndedManagerJob({ recent: [] })).toBeNull()
    const jobs: JobsResponse = {
      current: job({ id: 'run', state: 'running' }),
      last: job({ id: 'apt', kind: 'apt-update', endedAt: '2026-11-30T11:00:00Z' }),
      recent: [
        job({ id: 'up', endedAt: '2026-11-30T08:00:00Z' }),
        job({ id: 'pull', kind: 'image-pull', endedAt: '2026-11-30T09:00:00Z' }),
      ],
    }
    expect(latestEndedManagerJob(jobs)).toEqual({ id: 'pull', endedAt: '2026-11-30T09:00:00Z' })
    // 다른 관리자가 시작해 last로만 보이는 작업도 고른다.
    const other = job({ id: 'other', mine: false, endedAt: '2026-11-30T10:00:00Z' })
    expect(latestEndedManagerJob({ ...jobs, last: other })?.id).toBe('other')
  })

  describe('watchJobs', () => {
    const up = job({ id: 'up', endedAt: '2026-11-30T08:00:00Z' })
    const base: JobsResponse = { recent: [up] }

    it('처음 받은 목록은 기준으로만 두고, 목록이 없으면 그대로다', () => {
      expect(watchJobs(JOB_WATCH_START, null)).toEqual({ next: JOB_WATCH_START, ended: false })
      const first = watchJobs(JOB_WATCH_START, base)
      expect(first).toEqual({ next: { current: null, ended: { id: 'up', endedAt: up.endedAt } }, ended: false })
      expect(watchJobs(first.next, base).next).toBe(first.next)
      expect(watchJobs(first.next, null).next).toBe(first.next)
      // 끝난 작업이 하나도 없던 창에서 처음 끝난 작업도 잡는다.
      const empty = watchJobs(JOB_WATCH_START, { recent: [] }).next
      expect(watchJobs(empty, base).ended).toBe(true)
    })

    it('진행 중이던 작업이 사라지면 끝난 것이다', () => {
      let w = watchJobs(JOB_WATCH_START, base).next
      const running = { ...base, current: job({ id: 'run', state: 'running' }) }
      const started = watchJobs(w, running)
      expect(started.ended).toBe(false)
      w = started.next
      expect(w.current).toBe('run')
      // 결과 목록에 오기 전에 진행 중에서 빠져도 끝난 것으로 본다.
      expect(watchJobs(w, base).ended).toBe(true)
      const done = watchJobs(w, { recent: [job({ id: 'run', endedAt: '2026-11-30T09:00:00Z' }), up] })
      expect(done.ended).toBe(true)
      expect(done.next).toEqual({ current: null, ended: { id: 'run', endedAt: '2026-11-30T09:00:00Z' } })
    })

    it('목록을 받는 사이에 시작해 끝난 짧은 작업과, 끝나자마자 시작한 다음 작업을 잡는다', () => {
      const w = watchJobs(JOB_WATCH_START, base).next
      const short = { recent: [job({ id: 'short', kind: 'image-pull', endedAt: '2026-11-30T09:00:00Z' }), up] }
      expect(watchJobs(w, short).ended).toBe(true)
      const running = watchJobs(w, { ...base, current: job({ id: 'a', state: 'running' }) }).next
      const next = watchJobs(running, {
        current: job({ id: 'b', state: 'running' }),
        recent: [job({ id: 'a', endedAt: '2026-11-30T09:00:00Z' }), up],
      })
      expect(next.ended).toBe(true)
      expect(next.next.current).toBe('b')
    })

    it('가장 최근에 끝난 작업이 빠져 더 일찍 끝난 작업으로 바뀌면 끝난 것으로 보지 않는다', () => {
      // 다른 관리자의 compose 작업이 last로 보이다가 시스템 업데이트가 끝나 last가 바뀐다.
      const other = job({ id: 'other', mine: false, endedAt: '2026-11-30T10:00:00Z' })
      const w = watchJobs(JOB_WATCH_START, { ...base, last: other }).next
      const apt = job({ id: 'apt', kind: 'apt-upgrade', endedAt: '2026-11-30T11:00:00Z' })
      const after = watchJobs(w, { ...base, last: apt })
      expect(after).toEqual({ next: w, ended: false })
      // 모든 결과가 정리되어 비어도 같다.
      expect(watchJobs(w, { recent: [] })).toEqual({ next: w, ended: false })
      // 그 뒤에 기억한 것보다 늦게 끝난 작업은 잡는다.
      const later = job({ id: 'later', endedAt: '2026-11-30T12:00:00Z' })
      expect(watchJobs(w, { ...base, last: later }).ended).toBe(true)
    })

    it('시스템 업데이트만 진행되거나 끝나면 끝난 것이 아니다', () => {
      const w = watchJobs(JOB_WATCH_START, base).next
      const apt = watchJobs(w, { ...base, current: job({ id: 'apt', kind: 'apt-update', state: 'running' }) })
      expect(apt).toEqual({ next: w, ended: false })
      const aptDone = job({ id: 'apt', kind: 'apt-update', endedAt: '2026-11-30T12:00:00Z' })
      expect(watchJobs(w, { ...base, last: aptDone })).toEqual({ next: w, ended: false })
    })
  })

  it('이미지 받기의 머리말과 결과 알림', () => {
    expect(composeJobHeading({ kind: 'image-pull', state: 'running' })).toBe('containerManager.job.imagePull.running')
    expect(composeJobHeading({ kind: 'compose', command: 'pull', state: 'running' })).toBe('containerManager.job.pull.running')
    const pull = { id: '20261130-101500-1a2b3c4d', kind: 'image-pull' as const }
    expect(serverText(notice({ job: { ...pull, state: 'succeeded' }, count: 1, items: ['example/web:1.0'] }))).toEqual({
      title: 'containerManager.job.imagePull.succeeded',
      body: 'notifications.server.jobs.imagePull.succeeded',
      params: { names: 'example/web:1.0' },
    })
    expect(
      serverText(
        notice({
          code: 'jobFailed',
          level: 'error',
          job: { ...pull, state: 'failed', code: 'image_pull_failed' },
          count: 2,
          items: ['example/missing:1.0'],
        }),
      ),
    ).toEqual({
      title: 'containerManager.job.imagePull.failed',
      body: 'notifications.server.jobs.imagePull.failed',
      params: { names: 'example/missing:1.0', count: 2 },
    })
    expect(
      serverText(notice({ code: 'jobFailed', level: 'error', job: { ...pull, state: 'failed', code: 'image_pull_failed' } })),
    ).toEqual({ title: 'containerManager.job.imagePull.failed', body: 'notifications.server.jobs.code.imagePullFailed', params: {} })
  })

  it('작업 보기의 실패 안내는 이미지 받기면 이미지 목록을 확인하게 한다', () => {
    expect(managerJobReason({ kind: 'image-pull', code: 'job_lost' })).toBe('containerManager.job.imagePull.jobLost')
    expect(managerJobReason({ kind: 'image-pull', code: 'job_reboot' })).toBe('containerManager.job.imagePull.jobReboot')
    expect(managerJobReason({ kind: 'image-pull', code: 'job_timeout' })).toBe('containerManager.job.reason.jobTimeout')
    expect(managerJobReason({ kind: 'compose', code: 'job_lost' })).toBe('containerManager.job.reason.jobLost')
    expect(managerJobReason({ kind: 'compose', code: 'compose_failed' })).toBeNull()
    expect(managerJobReason({ kind: 'image-pull', code: 'image_pull_failed' })).toBeNull()
    expect(managerJobReason({ kind: 'compose' })).toBeNull()
  })
})
