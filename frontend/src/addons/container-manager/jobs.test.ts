import { describe, expect, it } from 'vitest'
import type { Notice } from '../../api/types.gen'
import { serverText } from '../../notifications/messages'
import { COMPOSE_COMMANDS, composeJobHeading, composeVerb, isComposeCommand, stepProgress } from './jobs'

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
