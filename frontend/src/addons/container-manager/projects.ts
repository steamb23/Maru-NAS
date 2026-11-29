// 컨테이너 관리자 창의 계산(프로젝트 표, 포트 링크, 찾기, 명령 가능 여부, 저장 거절 문구, 비밀 값 가리기).
// DOM에 의존하지 않아 node 환경에서 테스트한다.
import type { ComposeFileResponse, ComposePort, ComposeProject, Job, JobStep, JobsResponse } from '../../api/types.gen'
import { type ComposeCommand, COMPOSE_COMMANDS } from './jobs'

// OMV 워크벤치의 compose 화면 라우트(compose 플러그인 8.2 기준).
export const WORKBENCH_FILES_ROUTE = 'services/compose/files'
export const WORKBENCH_SETTINGS_ROUTE = 'services/compose/settings'

// StateBadge는 표의 상태 칸 한 줄이다. 실행 중·정지됨은 컨테이너 수를 함께 보인다.
export interface StateBadge {
  kind: 'running' | 'stopped' | 'down' | 'optional'
  count: number
  // 점의 색. 일부만 멈췄으면 경고, 모두 멈췄으면 쉼(idle), 내려갔으면 점 없음.
  level: 'ok' | 'warn' | 'idle' | 'none'
}

// stateBadges는 프로젝트의 상태 칸이다. 컨테이너 STATUS가 Up으로 시작하면 실행 중, 아니면 정지됨으로 센다.
// 컨테이너가 없으면 내려감, 모든 컨테이너가 선택 컨테이너라 상태가 비었으면 그렇게 보인다.
export function stateBadges(p: Pick<ComposeProject, 'states' | 'containers'>): StateBadge[] {
  const running = p.containers.filter((c) => c.status.startsWith('Up')).length
  const stopped = p.containers.length - running
  const out: StateBadge[] = []
  if (running > 0) out.push({ kind: 'running', count: running, level: 'ok' })
  if (stopped > 0) out.push({ kind: 'stopped', count: stopped, level: running > 0 ? 'warn' : 'idle' })
  if (out.length > 0) return out
  if (p.states.length === 0) return [{ kind: 'optional', count: 0, level: 'none' }]
  return [{ kind: 'down', count: 0, level: 'none' }]
}

// servicesSummary는 서비스 칸이다. 서비스 이름은 겹치지 않게(크기를 늘린 서비스) 모으고, 이미지는 첫 것과 나머지 수다.
export function servicesSummary(p: Pick<ComposeProject, 'containers'>): { services: string[]; image: string; moreImages: number } {
  const services = [...new Set(p.containers.map((c) => c.service).filter(Boolean))]
  const images = [...new Set(p.containers.map((c) => c.image).filter(Boolean))]
  return { services, image: images[0] ?? '', moreImages: Math.max(0, images.length - 1) }
}

// portLabel은 포트 표시다(8080→80/tcp, 열지 않은 포트는 80/tcp, 범위는 8000-8002→8000-8002/tcp).
export function portLabel(p: ComposePort): string {
  const span = (start: number) => (p.count && p.count > 1 ? `${start}-${start + p.count - 1}` : `${start}`)
  return p.published > 0 ? `${span(p.published)}→${span(p.target)}/${p.protocol}` : `${span(p.target)}/${p.protocol}`
}

function isLoopback(addr: string): boolean {
  return addr.startsWith('127.') || addr === '::1' || addr === '[::1]'
}

// portURL은 포트 링크다. 호스트에 연 TCP 포트이고 루프백에만 열지 않았을 때만 만든다. host는 OMV가 포트 링크에 쓰는
// 호스트(linkHost)이고, 없으면 대시보드를 연 주소의 호스트다.
export function portURL(p: ComposePort, host: string): string | null {
  if (p.protocol !== 'tcp' || p.published <= 0 || !host) return null
  if (p.addresses.length > 0 && p.addresses.every(isLoopback)) return null
  return `http://${host}:${p.published}/`
}

// matchProject는 찾기 칸의 낱말이 이름·설명·서비스·이미지 중 하나에 들어 있는지다(대소문자 무시).
export function matchProject(p: ComposeProject, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  const fields = [p.name, p.description, ...p.containers.flatMap((c) => [c.service, c.image])]
  return fields.some((f) => f.toLowerCase().includes(q))
}

// ProjectSortKey는 표에서 정렬할 수 있는 열이다.
export type ProjectSortKey = 'name' | 'state' | 'services' | 'ports' | 'modified'
export type SortDir = 'asc' | 'desc'

export interface ProjectSort {
  key: ProjectSortKey
  dir: SortDir
}

// DEFAULT_PROJECT_SORT는 창을 열 때의 정렬이다. 실행 중인 프로젝트가 위에 온다.
export const DEFAULT_PROJECT_SORT: ProjectSort = { key: 'state', dir: 'asc' }

// nextProjectSort는 열 머리글을 눌렀을 때의 정렬이다. 같은 열이면 방향을 바꾸고, 다른 열이면 그 열의 기본 방향이다
// (수정 시각은 최근 것부터, 나머지는 오름차순).
export function nextProjectSort(cur: ProjectSort, key: ProjectSortKey): ProjectSort {
  if (cur.key === key) return { key, dir: cur.dir === 'asc' ? 'desc' : 'asc' }
  return { key, dir: key === 'modified' ? 'desc' : 'asc' }
}

// stateRank는 상태 정렬의 순위다. 모두 실행 중, 일부 실행 중, 모두 정지됨, 내려감, 선택 서비스만 순서다.
// 표의 상태 칸(stateBadges)에서 구하므로 보이는 것과 어긋나지 않는다.
export function stateRank(p: Pick<ComposeProject, 'states' | 'containers'>): number {
  const kinds = stateBadges(p).map((b) => b.kind)
  if (kinds.includes('running')) return kinds.includes('stopped') ? 1 : 0
  if (kinds.includes('stopped')) return 2
  return kinds.includes('down') ? 3 : 4
}

// portNumber는 포트 정렬의 값이다. 표의 포트 칸에 처음 보이는 포트(열었으면 호스트 포트, 아니면 컨테이너 포트)다.
function portNumber(p: Pick<ComposeProject, 'ports'>): number | null {
  const first = p.ports[0]
  if (!first) return null
  return first.published > 0 ? first.published : first.target
}

function fileTime(p: Pick<ComposeProject, 'fileDate'>): number | null {
  const ms = p.fileDate ? Date.parse(p.fileDate) : NaN
  return Number.isNaN(ms) ? null : ms
}

// sortProjects는 sort로 정렬한 새 목록이다. 방향은 기준 값에만 적용하고, 같으면 언제나 이름 오름차순이다(10초마다
// 다시 받아도 같은 값의 행이 자리를 바꾸지 않게). 값이 없는 행(컨테이너·포트·수정 시각 없음)은 방향과 무관하게 뒤에 둔다.
// compare는 글자 비교(화면 언어의 Intl.Collator)다.
export function sortProjects(
  list: readonly ComposeProject[],
  sort: ProjectSort,
  compare: (a: string, b: string) => number,
): ComposeProject[] {
  const sign = sort.dir === 'asc' ? 1 : -1
  // 정렬 값. null은 값이 없음이다.
  const value = (p: ComposeProject): string | number | null => {
    switch (sort.key) {
      case 'name':
        return p.name
      case 'state':
        return stateRank(p)
      case 'services': {
        const s = servicesSummary(p).services
        return s.length > 0 ? s.join(', ') : null
      }
      case 'ports':
        return portNumber(p)
      case 'modified':
        return fileTime(p)
    }
  }
  // 화면 언어로 같은 이름(대소문자만 다름)이면 코드 단위 순서, 그다음 uuid로 순서를 고정한다.
  const raw = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0)
  const byName = (a: ComposeProject, b: ComposeProject) => compare(a.name, b.name) || raw(a.name, b.name) || raw(a.uuid, b.uuid)
  const keyed = list.map((p) => ({ p, v: value(p) }))
  keyed.sort((a, b) => {
    if (sort.key !== 'name') {
      if (a.v === null || b.v === null) {
        if (a.v !== b.v) return a.v === null ? 1 : -1
      } else {
        const c = typeof a.v === 'number' && typeof b.v === 'number' ? a.v - b.v : compare(String(a.v), String(b.v))
        if (c !== 0) return sign * c
      }
      return byName(a.p, b.p)
    }
    return sign * byName(a.p, b.p)
  })
  return keyed.map((x) => x.p)
}

// NAME_PATTERN은 새 프로젝트 이름이다(백엔드 containermanager.ValidName과 같다). 폴더와 compose 프로젝트 이름이 된다.
const NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/

export function validName(name: string): boolean {
  return NAME_PATTERN.test(name)
}

// nameTaken은 같은 이름(대소문자 무시)의 프로젝트가 있는지다. compose는 대소문자만 다른 두 이름을 같은 프로젝트로 본다.
export function nameTaken(projects: readonly Pick<ComposeProject, 'name'>[], name: string): boolean {
  const n = name.toLowerCase()
  return projects.some((p) => p.name.toLowerCase() === n)
}

// commandEnabled는 고른 프로젝트로 명령을 실행할 수 있는지다. 빌드 명령은 고른 프로젝트가 모두 빌드를 쓸 때만 된다.
export function commandEnabled(cmd: ComposeCommand, selected: readonly Pick<ComposeProject, 'build'>[]): boolean {
  if (selected.length === 0) return false
  if (COMPOSE_COMMANDS[cmd] === 'build') return selected.every((p) => p.build)
  return true
}

// FileTab은 편집기의 파일 탭이다.
export type FileTab = 'body' | 'env' | 'override'

// RejectMark는 저장 거절 문구가 가리키는 파일 탭과 줄 번호다.
export interface RejectMark {
  tab: FileTab
  line: number
}

// rejectMark는 OMV가 저장할 때 돌린 docker compose config의 오류 문구에서 줄을 찾는다. 검사는 첫머리 주석이 없는
// 임시 파일(test.yml, test.override.yml)을 보므로 줄 번호가 편집기와 같다. 파일 이름이 없으면 override가 비었을 때만
// compose 파일의 줄로 본다(어느 파일인지 모르면 표시하지 않는다).
export function rejectMark(detail: string, overrideEmpty: boolean): RejectMark | null {
  const m = /\bline (\d+)\b/.exec(detail)
  if (!m) return null
  const line = Number(m[1])
  if (!Number.isInteger(line) || line < 1) return null
  if (detail.includes('test.override.yml')) return { tab: 'override', line }
  if (detail.includes('test.yml')) return { tab: 'body', line }
  return overrideEmpty ? { tab: 'body', line } : null
}

// Draft는 편집 중인 파일 내용이다.
export type Draft = Pick<ComposeFileResponse, 'description' | 'body' | 'env' | 'override'>

// dirtyTabs는 저장한 내용과 다른 파일 탭이다. 설명은 따로 dirtyDraft가 본다.
export function dirtyTabs(draft: Draft, saved: Draft): Set<FileTab> {
  const out = new Set<FileTab>()
  for (const tab of ['body', 'env', 'override'] as const) if (draft[tab] !== saved[tab]) out.add(tab)
  return out
}

export function dirtyDraft(draft: Draft, saved: Draft): boolean {
  return draft.description !== saved.description || dirtyTabs(draft, saved).size > 0
}

// NEW_BODY는 새 프로젝트의 처음 compose 파일이다. 이미지를 채워야 저장할 수 있다.
export const NEW_BODY = 'services:\n  app:\n    image: \n    restart: unless-stopped\n'

// validDescription은 설명이 한 줄이고 백엔드 상한(512바이트) 안인지다. OMV가 compose 파일 첫머리 주석에 쓰므로 줄을 바꿀 수 없다.
export function validDescription(s: string): boolean {
  if (new TextEncoder().encode(s).length > 512) return false
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c < 0x20 || c === 0x7f) return false
  }
  return true
}

// Segment는 출력의 한 조각이다. secret이면 비밀번호처럼 보이는 값이다.
export interface Segment {
  text: string
  secret: boolean
}

// SECRET_PATTERN은 비밀번호처럼 보이는 키와 그 값이다(KEY=값, KEY: 값). 값은 따옴표로 감싼 문자열이나 공백 전까지다.
const SECRET_PATTERN =
  /([A-Za-z0-9_.-]*(?:PASSWORD|PASSWD|SECRET|TOKEN|API_?KEY|PRIVATE_?KEY|ACCESS_?KEY)[A-Za-z0-9_.-]*)(\s*[=:]\s*)("[^"\n]*"|'[^'\n]*'|[^\s,;]+)/gi

// maskSecrets는 출력을 비밀 값과 나머지로 나눈다. 화면에서만 가리는 것이며 서버는 원문을 준다.
export function maskSecrets(text: string): Segment[] {
  const out: Segment[] = []
  let last = 0
  for (const m of text.matchAll(SECRET_PATTERN)) {
    const valueStart = (m.index ?? 0) + m[1].length + m[2].length
    if (valueStart > last) out.push({ text: text.slice(last, valueStart), secret: false })
    out.push({ text: m[3], secret: true })
    last = valueStart + m[3].length
  }
  if (last < text.length) out.push({ text: text.slice(last), secret: false })
  return out
}

// splitLogPrefix는 docker compose logs 한 줄을 컨테이너 머리(이름과 "|")와 내용으로 나눈다. 머리가 없으면 prefix가 빈다.
export function splitLogPrefix(line: string): { prefix: string; rest: string } {
  const m = /^(\S+\s+\| )/.exec(line)
  return m ? { prefix: m[1], rest: line.slice(m[1].length) } : { prefix: '', rest: line }
}

// LogPiece는 로그 화면의 한 조각이다. prefix는 컨테이너 머리, secret은 가릴 값이다.
export interface LogPiece {
  text: string
  kind: 'prefix' | 'secret' | 'plain'
}

// logPieces는 docker compose logs 출력을 줄마다 컨테이너 머리와 내용으로 나누고, 내용에서 비밀번호처럼 보이는 값을
// 가려 낸다. 조각을 이으면 원문과 같다. split은 줄의 머리를 나누는 방법이다(컨테이너 하나의 로그는 시각, containers.ts의
// splitTimestamp).
export function logPieces(text: string, split: (line: string) => { prefix: string; rest: string } = splitLogPrefix): LogPiece[] {
  const out: LogPiece[] = []
  const lines = text.split('\n')
  lines.forEach((line, i) => {
    const { prefix, rest } = split(line)
    if (prefix) out.push({ text: prefix, kind: 'prefix' })
    for (const seg of maskSecrets(rest)) out.push({ text: seg.text, kind: seg.secret ? 'secret' : 'plain' })
    if (i < lines.length - 1) out.push({ text: '\n', kind: 'plain' })
  })
  return out
}

// composeJobs는 작업 목록에서 compose 작업을 고른다. current는 진행 중인 compose 작업, other는 진행 중인 다른 작업(시스템
// 업데이트)이다. 서버 작업은 한 번에 하나라 other가 있으면 compose 명령을 시작할 수 없다.
export function composeJobs(jobs: JobsResponse | null): { current: Job | null; other: Job | null; recent: Job[] } {
  if (!jobs) return { current: null, other: null, recent: [] }
  const cur = jobs.current
  const recent = [jobs.last, ...jobs.recent].filter((j): j is Job => !!j && j.kind === 'compose')
  return {
    current: cur?.kind === 'compose' ? cur : null,
    other: cur && cur.kind !== 'compose' ? cur : null,
    recent: recent.filter((j, i) => recent.findIndex((k) => k.id === j.id) === i),
  }
}

// pickComposeJob은 작업 보기에 그릴 compose 작업이다. 열어 달라고 한 작업, 진행 중인 작업, 가장 최근에 끝난 작업 순이다.
export function pickComposeJob(jobs: JobsResponse | null, requested: string | null): Job | null {
  const { current, recent } = composeJobs(jobs)
  if (requested) {
    if (current?.id === requested) return current
    const asked = recent.find((j) => j.id === requested)
    if (asked) return asked
  }
  if (current) return current
  // RFC 3339 UTC 시각이라 문자열 비교가 시각 순서다.
  return recent.reduce<Job | null>((a, j) => (!a || (j.endedAt ?? '') > (a.endedAt ?? '') ? j : a), null)
}

// LineKind는 작업 출력 한 줄의 모양이다. head는 단계 머리 줄(백엔드가 넣는 "==> 프로젝트: docker compose …"),
// fail은 OMV가 실패한 명령 끝에 붙이는 표시(*** ERROR #n ***)다.
export type LineKind = 'head' | 'fail' | 'plain'

const FAIL_LINE = /^\*\*\* ERROR #-?[0-9]+ \*\*\*\s*$/

export function lineKind(line: string): LineKind {
  if (line.startsWith('==> ')) return 'head'
  if (FAIL_LINE.test(line)) return 'fail'
  return 'plain'
}

// stepSeconds는 단계가 걸린 시간(초)이다. 시작하지 않았거나 끝나지 않았으면 null이다.
export function stepSeconds(step: Pick<JobStep, 'startedAt' | 'endedAt'>): number | null {
  if (!step.startedAt || !step.endedAt) return null
  const ms = Date.parse(step.endedAt) - Date.parse(step.startedAt)
  return Number.isFinite(ms) && ms >= 0 ? Math.round(ms / 1000) : null
}

// failedSteps는 실패했거나 결과를 모르는 단계의 이름이다(작업 보기의 실패 안내).
export function failedSteps(job: Pick<Job, 'steps'>): string[] {
  return (job.steps ?? []).filter((s) => s.state === 'failed' || s.state === 'unknown').map((s) => s.label)
}
