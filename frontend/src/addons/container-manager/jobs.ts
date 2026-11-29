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

// managerJobs는 작업 목록에서 컨테이너 관리자의 작업을 고른다. current는 진행 중인 이 창의 작업, other는 진행 중인
// 다른 작업(시스템 업데이트)이다. 서버 작업은 한 번에 하나라 other가 있으면 명령을 시작할 수 없다.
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

// stepProgress는 진행 중인 단계의 번호(1부터)와 이름이다. 단계가 없거나 진행 중인 단계가 없으면 null이다.
export function stepProgress(job: Pick<Job, 'steps'>): { n: number; total: number; label: string } | null {
  const steps = job.steps ?? []
  const i = steps.findIndex((s) => s.state === 'running')
  if (i < 0) return null
  return { n: i + 1, total: steps.length, label: steps[i].label }
}
