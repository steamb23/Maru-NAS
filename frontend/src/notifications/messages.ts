// 알림 문구 고르기. 저장소에는 코드와 치환값만 두고 문구 키는 여기서 정한다(언어를 바꾸면 그려진 알림도 바뀐다).
// DOM에 의존하지 않아 node 환경에서 테스트한다.
import type { ParseKeys } from 'i18next'
import { type Notice, type NoticeAction, NoticePowerSchedule } from '../api/types.gen'
import { type ManagerKind, composeJobHeading } from '../addons/container-manager/jobs'
import type { IconName } from '../icons/resolver'
import type { ClientEvent, ClientEventCode, NoticeLevel } from './model'

export interface NoticeText {
  title: ParseKeys
  // body는 없을 수 있다. params는 title·body·동작 단추 문구에 함께 넘긴다.
  body: ParseKeys | null
  params: Readonly<Record<string, string | number>>
  // times는 시각 치환값(Unix ms)이다. 그리는 쪽이 textParams로 화면 언어의 날짜·시각 문구로 바꿔 params에 더한다.
  times?: Readonly<Record<string, number>>
}

// noticeTimeText는 알림이 가리키는 시각의 문구다(예: 11월 10일 (화) 오전 3:00). timeZone이 없으면 이 브라우저의
// 시간대로 보인다. 이 브라우저가 모르는 시간대 이름이면 RangeError를 던진다.
export function noticeTimeText(ms: number, lang: string, timeZone?: string): string {
  return new Intl.DateTimeFormat(lang, {
    weekday: 'short',
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone,
  }).format(ms)
}

// textParams는 t()에 넘길 치환값이다. times를 화면 언어의 시각 문구로 바꿔 params와 합친다.
export function textParams(text: NoticeText, lang: string): Record<string, string | number> {
  const out: Record<string, string | number> = { ...text.params }
  for (const [key, ms] of Object.entries(text.times ?? {})) out[key] = noticeTimeText(ms, lang)
  return out
}

// LEVEL_ICONS는 수준마다의 아이콘이다. 색은 CSS(.notice-level-*)가 입힌다.
export const LEVEL_ICONS: Record<NoticeLevel, IconName> = {
  info: 'dialog-information-symbolic',
  success: 'process-completed-symbolic',
  warning: 'dialog-warning-symbolic',
  error: 'dialog-error-symbolic',
}

// serverText는 서버 알림의 문구다. Record라 코드가 늘면 tsc가 빠진 문구를 잡는다.
const SERVER_TEXT: Record<Notice['code'], (n: Notice) => NoticeText> = {
  sample: (n): NoticeText => {
    if (n.count === undefined) return { title: 'notifications.server.sample.title', body: 'notifications.server.sample.body', params: {} }
    return { title: 'notifications.server.sample.title', body: 'notifications.server.sample.bodyCount', params: { count: n.count } }
  },
  aptUpdates: (n): NoticeText => ({
    title: 'notifications.server.aptUpdates.title',
    body: 'notifications.server.aptUpdates.body',
    params: { count: n.count ?? n.items?.length ?? 0 },
  }),
  rebootRequired: (): NoticeText => ({
    title: 'notifications.server.rebootRequired.title',
    body: 'notifications.server.rebootRequired.body',
    params: {},
  }),
  jobSucceeded: (n) => jobText(n),
  jobFailed: (n) => jobText(n),
  jobUnknown: (n) => jobText(n),
  rebootScheduled: (n) => scheduleText(n, SCHEDULE_TEXT.reboot),
  shutdownScheduled: (n) => scheduleText(n, SCHEDULE_TEXT.shutdown),
  scanDone: (n): NoticeText => ({
    title: 'notifications.server.scanDone.title',
    body: scanBody(n, {
      system: 'notifications.server.scanDone.bodySystem',
      home: 'notifications.server.scanDone.bodyHome',
      named: 'notifications.server.scanDone.body',
    }),
    params: { name: scanName(n) },
  }),
  scanInterrupted: (n): NoticeText => ({
    title: 'notifications.server.scanInterrupted.title',
    body: scanBody(n, {
      system: 'notifications.server.scanInterrupted.bodySystem',
      home: 'notifications.server.scanInterrupted.bodyHome',
      named: 'notifications.server.scanInterrupted.body',
    }),
    params: { name: scanName(n) },
  }),
}

// scanName은 스캔한 대상의 이름이다.
const scanName = (n: Notice) => n.items?.[0] ?? ''

// scanBody는 대상의 종류(items[1])에 맞는 본문이다. 시스템 디스크의 이름은 경로(/), 홈의 이름은 계정이라 이름 대신 문구로 쓴다.
function scanBody(n: Notice, keys: Record<'system' | 'home' | 'named', ParseKeys>): ParseKeys {
  const kind = n.items?.[1]
  return kind === 'system' || kind === 'home' ? keys[kind] : keys.named
}

interface ScheduleKeys {
  title: ParseKeys
  body: ParseKeys
  bodyElsewhere: ParseKeys
}

// SCHEDULE_TEXT는 예약된 종료의 문구다. 예약한 사람(items[0])은 대시보드에서 예약했을 때만 온다.
const SCHEDULE_TEXT: Record<'reboot' | 'shutdown', ScheduleKeys> = {
  reboot: {
    title: 'notifications.server.rebootScheduled.title',
    body: 'notifications.server.rebootScheduled.body',
    bodyElsewhere: 'notifications.server.rebootScheduled.bodyElsewhere',
  },
  shutdown: {
    title: 'notifications.server.shutdownScheduled.title',
    body: 'notifications.server.shutdownScheduled.body',
    bodyElsewhere: 'notifications.server.shutdownScheduled.bodyElsewhere',
  },
}

function scheduleText(n: Notice, keys: ScheduleKeys): NoticeText {
  const at = n.at ? Date.parse(n.at) : NaN
  if (Number.isNaN(at)) return { title: keys.title, body: null, params: {} }
  const by = n.items?.[0]
  if (by) return { title: keys.title, body: keys.body, params: { by }, times: { at } }
  return { title: keys.title, body: keys.bodyElsewhere, params: {}, times: { at } }
}

// AptKind는 시스템 업데이트의 작업 종류다(컨테이너 관리자의 작업은 명령·이미지마다 문구가 달라 따로 고른다).
type AptKind = Exclude<NonNullable<Notice['job']>['kind'], ManagerKind>
type JobCode = NonNullable<NonNullable<Notice['job']>['code']>
type EndState = 'succeeded' | 'failed' | 'unknown'

// JOB_TITLES는 작업 종류와 결과마다의 제목이다.
const JOB_TITLES: Record<AptKind, Record<EndState, ParseKeys>> = {
  'apt-update': {
    succeeded: 'notifications.server.jobs.aptUpdate.succeeded.title',
    failed: 'notifications.server.jobs.aptUpdate.failed.title',
    unknown: 'notifications.server.jobs.aptUpdate.unknown.title',
  },
  'apt-upgrade': {
    succeeded: 'notifications.server.jobs.aptUpgrade.succeeded.title',
    failed: 'notifications.server.jobs.aptUpgrade.failed.title',
    unknown: 'notifications.server.jobs.aptUpgrade.unknown.title',
  },
}

// JOB_SUMMARIES는 성공한 작업의 요약 문구다(수가 있을 때, 없을 때).
const JOB_SUMMARIES: Record<AptKind, { count: ParseKeys; none: ParseKeys }> = {
  'apt-update': {
    count: 'notifications.server.jobs.aptUpdate.succeeded.body',
    none: 'notifications.server.jobs.aptUpdate.succeeded.bodyNone',
  },
  'apt-upgrade': {
    count: 'notifications.server.jobs.aptUpgrade.succeeded.body',
    none: 'notifications.server.jobs.aptUpgrade.succeeded.bodyNone',
  },
}

// JOB_CODE_TEXT는 실패·결과 모름의 이유다.
export const JOB_CODE_TEXT: Record<JobCode, ParseKeys> = {
  apt_failed: 'notifications.server.jobs.code.aptFailed',
  apt_core_removal: 'notifications.server.jobs.code.aptCoreRemoval',
  job_failed: 'notifications.server.jobs.code.jobFailed',
  job_lost: 'notifications.server.jobs.code.jobLost',
  job_reboot: 'notifications.server.jobs.code.jobReboot',
  job_timeout: 'notifications.server.jobs.code.jobTimeout',
  compose_failed: 'notifications.server.jobs.code.composeFailed',
  start_failed: 'notifications.server.jobs.code.startFailed',
  image_pull_failed: 'notifications.server.jobs.code.imagePullFailed',
}

// jobText는 작업 결과 알림의 문구다. 알림 코드가 결과를, job이 종류와 이유를 정한다.
function jobText(n: Notice): NoticeText {
  const state: EndState = n.code === 'jobSucceeded' ? 'succeeded' : n.code === 'jobFailed' ? 'failed' : 'unknown'
  if (n.job?.kind === 'compose') return composeText(n, state)
  if (n.job?.kind === 'image-pull') return imagePullText(n, state)
  const kind: AptKind = n.job?.kind ?? 'apt-upgrade'
  const title = JOB_TITLES[kind][state]
  if (state === 'succeeded') {
    const summary = JOB_SUMMARIES[kind]
    return n.count ? { title, body: summary.count, params: { count: n.count } } : { title, body: summary.none, params: {} }
  }
  const code = n.job?.code
  return { title, body: code ? JOB_CODE_TEXT[code] : null, params: {} }
}

// composeText는 컨테이너 관리자의 compose 작업 결과다. 제목은 명령과 결과, 본문은 프로젝트 이름(성공)이나 실패한
// 프로젝트 이름(실패)이다. items는 백엔드가 그렇게 채운다(jobs.stepSummary).
function composeText(n: Notice, state: EndState): NoticeText {
  const title = composeJobHeading({ command: n.job?.command, state })
  const names = (n.items ?? []).join(', ')
  if (state === 'succeeded') {
    return names ? { title, body: 'notifications.server.jobs.compose.succeeded', params: { names } } : { title, body: null, params: {} }
  }
  if (state === 'failed' && names) {
    return { title, body: 'notifications.server.jobs.compose.failed', params: { names, count: n.count ?? 0 } }
  }
  const code = n.job?.code
  return { title, body: code ? JOB_CODE_TEXT[code] : null, params: {} }
}

// imagePullText는 컨테이너 관리자의 이미지 받기 결과다. 본문은 받은 이미지(성공)나 받지 못한 이미지(실패)다. items는
// 백엔드가 단계 이름(이미지 참조)으로 채운다(jobs.stepSummary).
function imagePullText(n: Notice, state: EndState): NoticeText {
  const title = composeJobHeading({ kind: 'image-pull', state })
  const names = (n.items ?? []).join(', ')
  if (state === 'succeeded') {
    return names ? { title, body: 'notifications.server.jobs.imagePull.succeeded', params: { names } } : { title, body: null, params: {} }
  }
  if (state === 'failed' && names) {
    return { title, body: 'notifications.server.jobs.imagePull.failed', params: { names, count: n.count ?? 0 } }
  }
  const code = n.job?.code
  return { title, body: code ? JOB_CODE_TEXT[code] : null, params: {} }
}

export function serverText(n: Notice): NoticeText {
  return SERVER_TEXT[n.code](n)
}

// 클라이언트 알림의 문구. 수가 없으면(작업 전체가 멈춤) stopped 문구다. times는 시각(Unix ms)인 치환값 이름이다.
const CLIENT_TEXT: Record<
  ClientEventCode,
  { title: ParseKeys; body: ParseKeys; stopped?: ParseKeys; times?: readonly string[] }
> = {
  filesCopied: { title: 'notifications.client.filesCopied.title', body: 'notifications.client.filesCopied.body' },
  filesUploaded: { title: 'notifications.client.filesUploaded.title', body: 'notifications.client.filesUploaded.body' },
  filesDone: { title: 'notifications.client.filesDone.title', body: 'notifications.client.filesDone.body' },
  filesCopyFailed: {
    title: 'notifications.client.filesCopyFailed.title',
    body: 'notifications.client.filesCopyFailed.body',
    stopped: 'notifications.client.filesCopyFailed.bodyStopped',
  },
  filesUploadFailed: {
    title: 'notifications.client.filesUploadFailed.title',
    body: 'notifications.client.filesUploadFailed.body',
    stopped: 'notifications.client.filesUploadFailed.bodyStopped',
  },
  // 다른 디스크로 옮기며 복사했지만 휴지통으로 옮기지 못해 남긴 원본이 있다(count: 항목 수).
  filesMoveKept: { title: 'notifications.client.filesMoveKept.title', body: 'notifications.client.filesMoveKept.body' },
  addonMessage: { title: 'notifications.client.addonMessage.title', body: 'notifications.client.addonMessage.body' },
  // 예약된 다시 시작·종료가 10분 안으로 다가왔다(count: 남은 분, at: 예약 시각).
  rebootSoon: { title: 'notifications.client.rebootSoon.title', body: 'notifications.client.rebootSoon.body', times: ['at'] },
  shutdownSoon: {
    title: 'notifications.client.shutdownSoon.title',
    body: 'notifications.client.shutdownSoon.body',
    times: ['at'],
  },
}

export function clientText(e: ClientEvent): NoticeText {
  const text = CLIENT_TEXT[e.code]
  const params = e.params ?? {}
  const body = params.count === undefined && text.stopped ? text.stopped : text.body
  if (!text.times) return { title: text.title, body, params }
  const times: Record<string, number> = {}
  for (const name of text.times) {
    const v = params[name]
    if (typeof v === 'number') times[name] = v
  }
  return { title: text.title, body, params, times }
}

// actionLabel은 동작 단추의 문구다. 파일 작업 창처럼 결과를 자세히 보이는 앱은 "자세히 보기", 시스템 업데이트는
// 작업 결과면 "출력 보기", 아니면 "업데이트 보기"다.
export function actionLabel(action: NoticeAction, job = false): ParseKeys {
  switch (action.kind) {
    case 'app':
      if (action.app === 'packages') return job ? 'notifications.action.output' : 'notifications.action.updates'
      if (action.app === 'container-manager' && job) return 'notifications.action.output'
      return action.app === 'transfers' ? 'notifications.action.details' : 'notifications.action.open'
    case 'workbench':
      return 'notifications.action.workbench'
    case 'power':
      return action.page === NoticePowerSchedule ? 'notifications.action.schedule' : 'notifications.action.power'
  }
}
