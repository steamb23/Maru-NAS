// 컨테이너 관리자 창의 문구 키 표(명령 이름, 확인 문구, 단계 상태). DOM에 의존하지 않는다.
import type { ParseKeys } from 'i18next'
import type { JobStep } from '../../api/types.gen'
import type { IconName } from '../../icons/resolver'
import type { ContainerCommand } from './containers'
import type { ComposeCommand } from './jobs'

// StartError는 명령을 시작하지 못한 이유다. busy면 다른 서버 작업이 진행 중이다.
export type StartError = 'busy' | 'failed'

// COMMAND_LABELS는 명령 단추·메뉴의 이름이다.
export const COMMAND_LABELS: Record<ComposeCommand, ParseKeys> = {
  up: 'containerManager.command.up',
  'up-orphans': 'containerManager.command.upOrphans',
  down: 'containerManager.command.down',
  'down-orphans': 'containerManager.command.downOrphans',
  pull: 'containerManager.command.pull',
  restart: 'containerManager.command.restart',
  stop: 'containerManager.command.stop',
  build: 'containerManager.command.build',
  'build-pull': 'containerManager.command.buildPull',
  'build-nocache': 'containerManager.command.buildNocache',
}

// COMMAND_ICONS는 명령 단추의 아이콘이다.
export const COMMAND_ICONS: Record<ComposeCommand, IconName> = {
  up: 'go-up-symbolic',
  'up-orphans': 'go-up-symbolic',
  down: 'go-down-symbolic',
  'down-orphans': 'go-down-symbolic',
  pull: 'download-symbolic',
  restart: 'system-reboot-symbolic',
  stop: 'media-playback-stop-symbolic',
  build: 'applications-engineering-symbolic',
  'build-pull': 'applications-engineering-symbolic',
  'build-nocache': 'applications-engineering-symbolic',
}

// COMMAND_ARGS는 명령이 실행하는 docker compose 인자다(백엔드 commands.go의 표와 같다). 단추의 title로 보인다.
export const COMMAND_ARGS: Record<ComposeCommand, string> = {
  up: 'up -d',
  'up-orphans': 'up -d --remove-orphans',
  down: 'down',
  'down-orphans': 'down --remove-orphans',
  pull: 'pull',
  restart: 'restart',
  stop: 'stop',
  build: 'build',
  'build-pull': 'build --pull',
  'build-nocache': 'build --no-cache',
}

export interface ConfirmText {
  // one은 프로젝트 하나(이름), many는 여럿(수)일 때의 제목이다.
  one: ParseKeys
  many: ParseKeys
  body: ParseKeys
  // danger면 확인 단추를 위험 색으로 그리고 취소에 포커스한다(컨테이너를 지우는 명령).
  danger: boolean
}

const DOWN = {
  one: 'containerManager.confirm.down.one',
  many: 'containerManager.confirm.down.many',
} as const

// CONFIRMS는 실행 전에 확인을 묻는 명령의 문구다(백엔드 manifest의 Confirm과 같은 명령). 없는 명령은 바로 실행한다.
export const CONFIRMS: Partial<Record<ComposeCommand, ConfirmText>> = {
  down: { ...DOWN, body: 'containerManager.confirm.down.body', danger: true },
  'down-orphans': { ...DOWN, body: 'containerManager.confirm.downOrphans.body', danger: true },
  restart: {
    one: 'containerManager.confirm.restart.one',
    many: 'containerManager.confirm.restart.many',
    body: 'containerManager.confirm.restart.body',
    danger: false,
  },
  stop: {
    one: 'containerManager.confirm.stop.one',
    many: 'containerManager.confirm.stop.many',
    body: 'containerManager.confirm.stop.body',
    danger: false,
  },
}

// STEP_STATES는 작업 보기의 단계 상태 문구다.
export const STEP_STATES: Record<JobStep['state'], ParseKeys> = {
  pending: 'containerManager.job.stepState.pending',
  running: 'containerManager.job.stepState.running',
  succeeded: 'containerManager.job.stepState.succeeded',
  failed: 'containerManager.job.stepState.failed',
  unknown: 'containerManager.job.stepState.unknown',
  skipped: 'containerManager.job.stepState.skipped',
}

// CONTAINER_COMMAND_LABELS는 컨테이너 조작 단추·메뉴의 이름이다.
export const CONTAINER_COMMAND_LABELS: Record<ContainerCommand, ParseKeys> = {
  'container-start': 'containerManager.containers.command.start',
  'container-stop': 'containerManager.containers.command.stop',
  'container-restart': 'containerManager.containers.command.restart',
  'container-pause': 'containerManager.containers.command.pause',
  'container-unpause': 'containerManager.containers.command.unpause',
  'container-remove': 'containerManager.containers.command.remove',
}

// CONTAINER_RUNNING_LABELS는 행 끝의 진행 표시다.
export const CONTAINER_RUNNING_LABELS: Record<ContainerCommand, ParseKeys> = {
  'container-start': 'containerManager.containers.running.start',
  'container-stop': 'containerManager.containers.running.stop',
  'container-restart': 'containerManager.containers.running.restart',
  'container-pause': 'containerManager.containers.running.pause',
  'container-unpause': 'containerManager.containers.running.unpause',
  'container-remove': 'containerManager.containers.running.remove',
}

export const CONTAINER_COMMAND_ICONS: Record<ContainerCommand, IconName> = {
  'container-start': 'media-playback-start-symbolic',
  'container-stop': 'media-playback-stop-symbolic',
  'container-restart': 'system-reboot-symbolic',
  'container-pause': 'media-playback-pause-symbolic',
  'container-unpause': 'media-playback-start-symbolic',
  'container-remove': 'user-trash-symbolic',
}

// CONTAINER_CONFIRMS는 실행 전에 확인을 묻는 컨테이너 조작의 문구다(백엔드 manifest의 Confirm과 같은 조작). 없는 조작은
// 바로 실행한다.
export const CONTAINER_CONFIRMS: Partial<Record<ContainerCommand, ConfirmText>> = {
  'container-stop': {
    one: 'containerManager.containers.confirm.stop.one',
    many: 'containerManager.containers.confirm.stop.many',
    body: 'containerManager.containers.confirm.stop.body',
    danger: false,
  },
  'container-restart': {
    one: 'containerManager.containers.confirm.restart.one',
    many: 'containerManager.containers.confirm.restart.many',
    body: 'containerManager.containers.confirm.restart.body',
    danger: false,
  },
  'container-remove': {
    one: 'containerManager.containers.confirm.remove.one',
    many: 'containerManager.containers.confirm.remove.many',
    body: 'containerManager.containers.confirm.remove.body',
    danger: true,
  },
}
