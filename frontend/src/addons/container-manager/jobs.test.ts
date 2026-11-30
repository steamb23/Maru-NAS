import { describe, expect, it } from 'vitest'
import type { Job, JobsResponse, Notice } from '../../api/types.gen'
import { serverText } from '../../notifications/messages'
import {
  COMPOSE_COMMANDS,
  composeJobHeading,
  composeVerb,
  isComposeCommand,
  latestEndedManagerJob,
  managerJobReason,
  managerJobs,
  pickManagerJob,
  stepProgress,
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
    expect(latestEndedManagerJob(jobs)).toBe('pull')
    // 다른 관리자가 시작해 last로만 보이는 작업도 고른다.
    const other = job({ id: 'other', mine: false, endedAt: '2026-11-30T10:00:00Z' })
    expect(latestEndedManagerJob({ ...jobs, last: other })).toBe('other')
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
