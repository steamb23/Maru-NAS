// 컨테이너 관리자의 서버 백그라운드 작업(종류 compose, image-pull)의 명령과 문구 키. 창, 알림 문구, 알림 센터의
// 진행 중인 작업이 함께 쓴다. DOM에 의존하지 않아 node 환경에서 테스트한다.
import type { ParseKeys } from 'i18next'
import type { Job, JobsResponse } from '../../api/types.gen'

// ManagerKind는 컨테이너 관리자가 시작하는 작업 종류다(compose 명령, 이미지 받기).
export type ManagerKind = Extract<Job['kind'], 'compose' | 'image-pull'>

const MANAGER_KINDS: readonly string[] = ['compose', 'image-pull'] satisfies ManagerKind[]

// isManagerJob은 컨테이너 관리자의 작업인지다.
export function isManagerJob<T extends Pick<Job, 'kind'>>(job: T): job is T & { kind: ManagerKind } {
  return MANAGER_KINDS.includes(job.kind)
}

// managerJobs는 작업 목록에서 컨테이너 관리자의 작업을 고른다. current는 진행 중인 이 창의 작업(compose 명령, 이미지
// 받기), other는 진행 중인 다른 작업(시스템 업데이트)이다. 서버 작업은 한 번에 하나라 둘 중 하나라도 있으면 새 작업을
// 시작할 수 없다.
export function managerJobs(jobs: JobsResponse | null): { current: Job | null; other: Job | null; recent: Job[] } {
  if (!jobs) return { current: null, other: null, recent: [] }
  const cur = jobs.current ?? null
  const recent = [jobs.last, ...jobs.recent].filter((j): j is Job => !!j && isManagerJob(j))
  return {
    current: cur && isManagerJob(cur) ? cur : null,
    other: cur && !isManagerJob(cur) ? cur : null,
    recent: recent.filter((j, i) => recent.findIndex((k) => k.id === j.id) === i),
  }
}

// EndedMark는 끝난 작업 하나의 id와 끝난 시각(RFC 3339 UTC)이다.
export interface EndedMark {
  id: string
  endedAt: string
}

// latestEndedManagerJob은 끝난 이 창의 작업 가운데 가장 최근에 끝난 것이다. 없으면 null이다.
export function latestEndedManagerJob(jobs: JobsResponse | null): EndedMark | null {
  let latest: EndedMark | null = null
  for (const j of managerJobs(jobs).recent) {
    const endedAt = j.endedAt ?? ''
    // RFC 3339 UTC 시각이라 문자열 비교가 시각 순서다.
    if (!latest || endedAt > latest.endedAt) latest = { id: j.id, endedAt }
  }
  return latest
}

// JobWatch는 창이 지켜본 작업 상태다. ended가 undefined면 아직 작업 목록을 받지 못했다.
export interface JobWatch {
  current: string | null
  ended: EndedMark | null | undefined
}

export const JOB_WATCH_START: JobWatch = { current: null, ended: undefined }

// watchJobs는 새 작업 목록을 보고 이 창의 작업이 끝났는지(목록을 다시 받을지)와 다음에 기억할 상태를 정한다.
//   - 진행 중이던 작업이 사라졌거나 기억한 것보다 늦게 끝난 작업이 생겼으면 끝난 것이다. 뒤쪽은 작업 목록을 받는 사이
//     (한가할 때 30초)에 시작해 끝난 짧은 작업(다른 탭이나 다른 관리자가 시작한 작업)을 잡는다.
//   - 가장 최근에 끝난 작업이 목록에서 빠져 더 일찍 끝난 작업으로 바뀌면(다른 관리자의 작업 뒤에 시스템 업데이트가 끝나
//     last가 바뀔 때 등) 끝난 것으로 보지 않고 기억도 되돌리지 않는다. 목록을 다시 받으면 이미지 목록이 레지스트리 확인을
//     다시 하므로 헛되이 부르지 않는다.
//   - 처음 받은 목록은 기준으로만 둔다. 목록이 없으면(아직 받지 못함) 아무것도 바꾸지 않는다.
// 바뀐 것이 없으면 prev를 그대로 돌려준다(그리는 중에 상태를 바꾸는 쪽이 같은지 비교한다).
export function watchJobs(prev: JobWatch, jobs: JobsResponse | null): { next: JobWatch; ended: boolean } {
  if (!jobs) return { next: prev, ended: false }
  const current = managerJobs(jobs).current?.id ?? null
  const latest = latestEndedManagerJob(jobs)
  const later =
    prev.ended !== undefined &&
    latest !== null &&
    (prev.ended === null ||
      latest.endedAt > prev.ended.endedAt ||
      (latest.endedAt === prev.ended.endedAt && latest.id !== prev.ended.id))
  const stopped = prev.current !== null && current === null
  const ended = prev.ended === undefined || later ? latest : prev.ended
  if (current === prev.current && ended === prev.ended) return { next: prev, ended: false }
  return { next: { current, ended }, ended: stopped || later }
}

// pickManagerJob은 작업 보기에 그릴 작업이다. 열어 달라고 한 작업, 진행 중인 작업, 가장 최근에 끝난 작업 순이다.
export function pickManagerJob(jobs: JobsResponse | null, requested: string | null): Job | null {
  const { current, recent } = managerJobs(jobs)
  if (requested) {
    if (current?.id === requested) return current
    const asked = recent.find((j) => j.id === requested)
    if (asked) return asked
  }
  if (current) return current
  // RFC 3339 UTC 시각이라 문자열 비교가 시각 순서다.
  return recent.reduce<Job | null>((a, j) => (!a || (j.endedAt ?? '') > (a.endedAt ?? '') ? j : a), null)
}

// ComposeVerb는 문구를 고르는 명령 묶음이다(고아 컨테이너 지우기·빌드 방식은 같은 문구를 쓴다).
export type ComposeVerb = 'up' | 'down' | 'pull' | 'restart' | 'stop' | 'build'

// COMPOSE_COMMANDS는 작업의 명령(Job.command)과 그 묶음이다. 백엔드 container-manager의 명령 표(commands.go)와 같은
// 이름이어야 한다. 이름은 그 명령을 시작하는 조작 이름이기도 하다.
export const COMPOSE_COMMANDS = {
  up: 'up',
  'up-orphans': 'up',
  down: 'down',
  'down-orphans': 'down',
  pull: 'pull',
  restart: 'restart',
  stop: 'stop',
  build: 'build',
  'build-pull': 'build',
  'build-nocache': 'build',
} as const satisfies Record<string, ComposeVerb>

export type ComposeCommand = keyof typeof COMPOSE_COMMANDS

export function isComposeCommand(s: string | undefined): s is ComposeCommand {
  return s !== undefined && Object.hasOwn(COMPOSE_COMMANDS, s)
}

// composeVerb는 명령의 묶음이다. 모르는 명령(새 백엔드의 명령)은 올리기 문구로 보인다.
export function composeVerb(command: string | undefined): ComposeVerb {
  return isComposeCommand(command) ? COMPOSE_COMMANDS[command] : 'up'
}

type State = Job['state']

// HEADINGS는 작업 머리말이다(진행 중이면 하는 일, 끝났으면 결과). 알림 제목도 끝난 상태의 이 문구를 쓴다.
const HEADINGS: Record<ComposeVerb, Record<State, ParseKeys>> = {
  up: {
    running: 'containerManager.job.up.running',
    succeeded: 'containerManager.job.up.succeeded',
    failed: 'containerManager.job.up.failed',
    unknown: 'containerManager.job.up.unknown',
  },
  down: {
    running: 'containerManager.job.down.running',
    succeeded: 'containerManager.job.down.succeeded',
    failed: 'containerManager.job.down.failed',
    unknown: 'containerManager.job.down.unknown',
  },
  pull: {
    running: 'containerManager.job.pull.running',
    succeeded: 'containerManager.job.pull.succeeded',
    failed: 'containerManager.job.pull.failed',
    unknown: 'containerManager.job.pull.unknown',
  },
  restart: {
    running: 'containerManager.job.restart.running',
    succeeded: 'containerManager.job.restart.succeeded',
    failed: 'containerManager.job.restart.failed',
    unknown: 'containerManager.job.restart.unknown',
  },
  stop: {
    running: 'containerManager.job.stop.running',
    succeeded: 'containerManager.job.stop.succeeded',
    failed: 'containerManager.job.stop.failed',
    unknown: 'containerManager.job.stop.unknown',
  },
  build: {
    running: 'containerManager.job.build.running',
    succeeded: 'containerManager.job.build.succeeded',
    failed: 'containerManager.job.build.failed',
    unknown: 'containerManager.job.build.unknown',
  },
}

// IMAGE_PULL_HEADINGS는 이미지 받기 작업(이미지 보기의 받기)의 머리말이다.
const IMAGE_PULL_HEADINGS: Record<State, ParseKeys> = {
  running: 'containerManager.job.imagePull.running',
  succeeded: 'containerManager.job.imagePull.succeeded',
  failed: 'containerManager.job.imagePull.failed',
  unknown: 'containerManager.job.imagePull.unknown',
}

// composeJobHeading은 컨테이너 관리자 작업의 머리말이다. 종류를 모르면(옛 알림) compose 명령으로 본다.
export function composeJobHeading(job: Pick<Job, 'command' | 'state'> & { kind?: Job['kind'] }): ParseKeys {
  if (job.kind === 'image-pull') return IMAGE_PULL_HEADINGS[job.state]
  return HEADINGS[composeVerb(job.command)][job.state]
}

// REASONS는 작업 전체의 실패·결과 모름의 이유다. 명령이 실패한 단계가 있으면(compose_failed, image_pull_failed) 작업 보기가
// 실패한 프로젝트·이미지 이름으로 따로 알린다.
const REASONS: Partial<Record<NonNullable<Job['code']>, ParseKeys>> = {
  start_failed: 'containerManager.job.reason.startFailed',
  job_failed: 'containerManager.job.reason.jobFailed',
  job_lost: 'containerManager.job.reason.jobLost',
  job_reboot: 'containerManager.job.reason.jobReboot',
  job_timeout: 'containerManager.job.reason.jobTimeout',
}

// IMAGE_PULL_REASONS는 이미지 받기 작업에서 REASONS 대신 쓰는 이유다(프로젝트 상태 대신 이미지 목록을 확인하게 한다).
const IMAGE_PULL_REASONS: Partial<Record<NonNullable<Job['code']>, ParseKeys>> = {
  job_lost: 'containerManager.job.imagePull.jobLost',
  job_reboot: 'containerManager.job.imagePull.jobReboot',
}

// managerJobReason은 작업 보기의 실패 안내에 쓰는 이유다. 코드가 없거나 단계별 실패 코드면 null이다.
export function managerJobReason(job: Pick<Job, 'code'> & { kind?: Job['kind'] }): ParseKeys | null {
  if (!job.code || job.code === 'compose_failed' || job.code === 'image_pull_failed') return null
  return (job.kind === 'image-pull' ? IMAGE_PULL_REASONS[job.code] : undefined) ?? REASONS[job.code] ?? null
}

// stepProgress는 진행 중인 단계의 번호(1부터)와 이름이다. 단계가 없거나 진행 중인 단계가 없으면 null이다.
export function stepProgress(job: Pick<Job, 'steps'>): { n: number; total: number; label: string } | null {
  const steps = job.steps ?? []
  const i = steps.findIndex((s) => s.state === 'running')
  if (i < 0) return null
  return { n: i + 1, total: steps.length, label: steps[i].label }
}
