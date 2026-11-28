// 컨테이너 관리자의 compose 작업(서버 백그라운드 작업 종류 compose)의 명령과 문구 키. 창, 알림 문구, 알림 센터의
// 진행 중인 작업이 함께 쓴다. DOM에 의존하지 않아 node 환경에서 테스트한다.
import type { ParseKeys } from 'i18next'
import type { Job } from '../../api/types.gen'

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

export function composeJobHeading(job: Pick<Job, 'command' | 'state'>): ParseKeys {
  return HEADINGS[composeVerb(job.command)][job.state]
}

// stepProgress는 진행 중인 단계의 번호(1부터)와 이름이다. 단계가 없거나 진행 중인 단계가 없으면 null이다.
export function stepProgress(job: Pick<Job, 'steps'>): { n: number; total: number; label: string } | null {
  const steps = job.steps ?? []
  const i = steps.findIndex((s) => s.state === 'running')
  if (i < 0) return null
  return { n: i + 1, total: steps.length, label: steps[i].label }
}
