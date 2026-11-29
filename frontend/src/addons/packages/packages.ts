// 시스템 업데이트 창의 계산. DOM에 의존하지 않아 node 환경에서 테스트한다.
import type { ParseKeys } from 'i18next'
import type { Job, JobsResponse, PackageUpdate } from '../../api/types.gen'
import type { ActionErrorCode } from '../common/actionState'
import { type ManagerKind, composeJobHeading } from '../container-manager/jobs'

// OMV 워크벤치의 업데이트 관리 라우트(8.0부터 같다).
export const UPDATE_SETTINGS_ROUTE = 'system/updatemgmt/settings/software'

// changelogRoute는 패키지 하나의 변경 기록 화면이다(워크벤치가 .deb를 내려받아 보여 준다).
export function changelogRoute(filename: string): string {
  return `system/updatemgmt/updates/changelog/${encodeURIComponent(filename)}`
}

// totalSize는 내려받을 크기의 합이다.
export function totalSize(pkgs: readonly PackageUpdate[]): number {
  return pkgs.reduce((sum, p) => sum + p.size, 0)
}

// JobKind는 시스템 업데이트 창이 다루는 작업 종류다. 컨테이너 관리자의 작업(compose, image-pull)은 같은 작업 칸을 쓰지만
// 이 창의 작업이 아니다.
export type JobKind = Exclude<Job['kind'], ManagerKind>
export type JobCode = NonNullable<Job['code']>

const APT_KINDS: readonly string[] = ['apt-update', 'apt-upgrade'] satisfies JobKind[]

// isAptJob은 이 창이 다루는 작업인지다.
export function isAptJob(job: Job): job is Job & { kind: JobKind } {
  return APT_KINDS.includes(job.kind)
}

// aptJobs는 작업 목록에서 이 창의 작업만 남긴다. 다른 종류의 진행 중인 작업은 other로 따로 준다(그동안은 확인·설치를
// 시작할 수 없다. 서버 백그라운드 작업은 한 번에 하나다).
export function aptJobs(jobs: JobsResponse | null): { jobs: JobsResponse | null; other: Job | null } {
  if (!jobs) return { jobs: null, other: null }
  const current = jobs.current && isAptJob(jobs.current) ? jobs.current : undefined
  const last = jobs.last && isAptJob(jobs.last) ? jobs.last : undefined
  return {
    jobs: { current, last, recent: jobs.recent.filter(isAptJob) },
    other: jobs.current && !isAptJob(jobs.current) ? jobs.current : null,
  }
}

// pickJob은 작업 보기에 그릴 작업이다. 진행 중인 작업이 먼저이고, 아니면 열어 달라고 한 작업(알림의 출력 보기),
// 그것도 없으면 가장 최근에 끝난 작업이다. 끝난 작업은 이 사용자의 결과와 마지막으로 끝난 작업(last, 다른 관리자가
// 시작했을 수 있다)에서 고른다.
export function pickJob(jobs: JobsResponse | null, requested: string | null): Job | null {
  if (!jobs) return null
  if (jobs.current) return jobs.current
  const { last } = jobs
  const pool = last ? [last, ...jobs.recent.filter((j) => j.id !== last.id)] : jobs.recent
  const asked = pool.find((j) => j.id === requested)
  if (asked) return asked
  // RFC 3339 UTC 시각이라 문자열 비교가 시각 순서다.
  return pool.reduce<Job | null>((a, j) => (!a || (j.endedAt ?? '') > (a.endedAt ?? '') ? j : a), null)
}

// JOB_HEADINGS는 작업 보기 머리말이다(진행 중이면 종류, 끝났으면 종류와 결과).
const JOB_HEADINGS: Record<JobKind, Record<Job['state'], ParseKeys>> = {
  'apt-update': {
    running: 'packages.job.update.running',
    succeeded: 'packages.job.update.succeeded',
    failed: 'packages.job.update.failed',
    unknown: 'packages.job.update.unknown',
  },
  'apt-upgrade': {
    running: 'packages.job.upgrade.running',
    succeeded: 'packages.job.upgrade.succeeded',
    failed: 'packages.job.upgrade.failed',
    unknown: 'packages.job.upgrade.unknown',
  },
}

export function jobHeading(job: Job): ParseKeys {
  return isAptJob(job) ? JOB_HEADINGS[job.kind][job.state] : composeJobHeading(job)
}

// JOB_REASONS는 실패·결과 모름의 이유와 할 일이다(compose 작업만의 코드는 없다).
const JOB_REASONS: Partial<Record<JobCode, ParseKeys>> = {
  apt_failed: 'packages.job.reason.aptFailed',
  apt_core_removal: 'packages.job.reason.aptCoreRemoval',
  job_failed: 'packages.job.reason.jobFailed',
  job_lost: 'packages.job.reason.jobLost',
  job_reboot: 'packages.job.reason.jobReboot',
  job_timeout: 'packages.job.reason.jobTimeout',
}

export function jobReason(job: Job): ParseKeys | null {
  return (job.code && JOB_REASONS[job.code]) || null
}

// START_ERRORS는 작업을 시작하지 못한 이유다. 적용 대기는 워크벤치에서 적용하도록 안내한다.
const START_ERRORS: Partial<Record<ActionErrorCode, { title: ParseKeys; body: ParseKeys }>> = {
  apt_locked: { title: 'packages.start.locked.title', body: 'packages.start.locked.body' },
  config_dirty: { title: 'packages.start.dirty.title', body: 'packages.start.dirty.body' },
  job_busy: { title: 'packages.start.busy.title', body: 'packages.start.busy.body' },
}

export function startError(code: ActionErrorCode): { title: ParseKeys; body: ParseKeys } {
  return START_ERRORS[code] ?? { title: 'packages.start.failed.title', body: 'packages.start.failed.body' }
}
