// 디스크 용량 분석 화면의 순수 계산: 대상과 기록 고르기, 경로, 시각과 증가량 표기, 문구 키. DOM에 의존하지 않아 node
// 환경에서 테스트한다.
import type { ParseKeys } from 'i18next'
import { ApiError } from '../../api/client'
import type { DiskUsageKind, DiskUsageNode, DiskUsageRecord, DiskUsageScan, DiskUsageTarget } from '../../api/types.gen'
import { type Crumb, joinPath, within } from '../../files/paths'
import type { IconName } from '../../icons/resolver'
import { formatBytes, formatPercent } from '../common/format'

export const TABS = ['folders', 'files', 'kinds', 'ages', 'owners', 'growth'] as const
export type Tab = (typeof TABS)[number]

export const TAB_KEYS: Record<Tab, ParseKeys> = {
  folders: 'diskUsage.tabs.folders',
  files: 'diskUsage.tabs.files',
  kinds: 'diskUsage.tabs.kinds',
  ages: 'diskUsage.tabs.ages',
  owners: 'diskUsage.tabs.owners',
  growth: 'diskUsage.tabs.growth',
}

export type Mode = DiskUsageRecord['mode']

export const MODE_KEYS: Record<Mode, ParseKeys> = { full: 'diskUsage.mode.full', own: 'diskUsage.mode.own' }
export const MODE_ICONS: Record<Mode, IconName> = {
  full: 'drive-harddisk-symbolic',
  own: 'workspacelistentryicon-person-symbolic',
}

// NAMED_TARGETS는 이름 대신 화면 문구로 보이는 대상이다(시스템 디스크의 이름은 경로 /, 홈은 계정 이름이다).
export const NAMED_TARGETS: Partial<Record<DiskUsageTarget['kind'], ParseKeys>> = {
  system: 'diskUsage.target.system',
  home: 'diskUsage.target.home',
}

export const TARGET_ICONS: Record<DiskUsageTarget['kind'], IconName> = {
  disk: 'drive-harddisk-symbolic',
  system: 'network-server-symbolic',
  share: 'folder-remote-symbolic',
  home: 'user-home-symbolic',
}

// scopeOf는 대상을 볼 때 기록에서 처음 보일 폴더다. 공유 폴더와 홈은 그 디스크의 기록을 함께 쓸 수 있다.
export const scopeOf = (target: DiskUsageTarget, record: DiskUsageRecord): string =>
  within(target.path, record.target) ? target.path : record.target

// resultKeyOf는 기록의 내용이 바뀌면 달라진다(폴더 다시 스캔, 지우거나 옮긴 항목 빼기).
export const resultKeyOf = (r: DiskUsageRecord): string => [r.id, r.changed ?? 0, r.trashed ?? 0, r.rescans?.at(-1)?.at ?? 0, r.size].join(':')

// comparable은 current와 증가량을 비교할 수 있는 다른 기록이다(최근 것부터). 같은 방식으로 끝까지 마친 것만 비교하고,
// 내 권한 스캔은 같은 사용자의 것만 비교한다.
export function comparable(records: readonly DiskUsageRecord[], current: DiskUsageRecord): DiskUsageRecord[] {
  if (current.state !== 'done') return []
  return records.filter(
    (r) =>
      r.id !== current.id &&
      r.state === 'done' &&
      !r.hidden &&
      r.mode === current.mode &&
      (r.mode === 'full' || r.user === current.user),
  )
}

// baseFor는 current와 비교할 기록이다. 고른 것(wanted)이 남아 있으면 그것이고, 없으면 그 시각(없으면 current)의 바로 앞,
// 그것도 없으면 뒤의 기록이다. 처음 고를 때는 앞의 기록만 쓴다(이전과 비교하는 화면이므로).
export function baseFor(records: readonly DiskUsageRecord[], current: DiskUsageRecord, wanted?: { id: string; at: number }): DiskUsageRecord | null {
  const list = comparable(records, current)
  if (wanted) {
    const kept = list.find((r) => r.id === wanted.id)
    if (kept) return kept
    const before = list.find((r) => r.at < wanted.at)
    return before ?? list.findLast((r) => r.at > wanted.at) ?? null
  }
  return list.find((r) => r.at < current.at) ?? null
}

// isLatest는 이 기록을 고칠 수 있는지다(폴더 다시 스캔, 파일 관리 뒤 결과 보정). 끝까지 마친 가장 최근 기록만 고친다.
// 이전 기록을 고치면 그 시점과의 비교가 틀어진다.
export function isLatest(records: readonly DiskUsageRecord[], record: DiskUsageRecord): boolean {
  if (record.state !== 'done') return false
  return records.find((r) => r.state === 'done' && r.mode === record.mode && (r.mode === 'full' || r.user === record.user))?.id === record.id
}

// keepLatest는 "최신만 남기고 지우기"가 남길 기록과 지울 기록이다. 내가 지울 수 있는 기록(서버가 준 목록) 안에서
// 스캔 방식과 상관없이 끝까지 마친 가장 최근 것을 남긴다. 그런 기록이 없거나 지울 것이 없으면 null이다.
export function keepLatest(records: readonly DiskUsageRecord[]): { keep: DiskUsageRecord; remove: string[] } | null {
  const keep = records.find((r) => r.state === 'done' && !r.hidden)
  if (!keep || records.length < 2) return null
  return { keep, remove: records.filter((r) => r.id !== keep.id).map((r) => r.id) }
}

// crumbsIn은 top(대상)부터 dir까지의 경로 단계다.
export function crumbsIn(top: string, topName: string, dir: string): Crumb[] {
  const out: Crumb[] = [{ name: topName, path: top }]
  if (dir === top || !within(dir, top)) return out
  let cur = top
  for (const name of dir.slice(top === '/' ? 1 : top.length + 1).split('/')) {
    cur = joinPath(cur, name)
    out.push({ name, path: cur })
  }
  return out
}

// placeLabel은 파일이 든 폴더의 위치다(대상 아래 폴더 이름을 " / "로 잇는다). 대상 바로 아래면 대상 이름이다.
export function placeLabel(top: string, topName: string, dir: string): string {
  const c = crumbsIn(top, topName, dir)
  return (c.length > 1 ? c.slice(1) : c).map((x) => x.name).join(' / ')
}

// ancestorsIn은 dir(포함)부터 path의 바로 위까지의 폴더다(트리에서 path를 보이려면 펼칠 폴더).
export function ancestorsIn(dir: string, path: string): string[] {
  if (path === dir || !within(path, dir)) return []
  return crumbsIn(dir, '', path)
    .slice(0, -1)
    .map((c) => c.path)
}

// 종류와 폴더의 색 번호. 1~5는 정해진 색이고 0은 회색(나머지)이다.
export type Hue = 0 | 1 | 2 | 3 | 4 | 5
export const HUES = 5

// hueOf는 크기순으로 index번째 폴더의 색이다. 다섯을 넘으면 회색이다.
export const hueOf = (index: number): Hue => (index < HUES ? ((index + 1) as Hue) : 0)

// FolderSort는 폴더 표의 순서다. 항목을 나눠 받으므로 정렬은 서버가 한다.
export type FolderSortKey = 'size' | 'name' | 'delta' | 'files'
export interface FolderSort {
  key: FolderSortKey
  dir: 'asc' | 'desc'
}

export const DEFAULT_FOLDER_SORT: FolderSort = { key: 'size', dir: 'desc' }

// nextFolderSort는 열 머리글을 눌렀을 때의 순서다. 같은 열이면 뒤집고, 다른 열이면 이름은 가나다순, 값은 큰 것부터다.
export function nextFolderSort(cur: FolderSort, key: FolderSortKey): FolderSort {
  if (cur.key === key) return { key, dir: cur.dir === 'asc' ? 'desc' : 'asc' }
  return { key, dir: key === 'name' ? 'asc' : 'desc' }
}

// folderSortFor는 지금 쓸 순서다. 비교할 기록이 없으면 증가량 열이 없으므로 기본 순서를 쓴다.
export const folderSortFor = (sort: FolderSort, hasBase: boolean): FolderSort => (sort.key === 'delta' && !hasBase ? DEFAULT_FOLDER_SORT : sort)

// KIND_HUES는 파일 종류의 색이다. 크기 순서가 바뀌어도 종류의 색은 바뀌지 않는다.
export const KIND_HUES: Record<DiskUsageKind['kind'], Hue> = {
  video: 1,
  disk: 2,
  image: 3,
  audio: 4,
  archive: 5,
  document: 0,
  data: 0,
  code: 0,
  other: 0,
}

export const KIND_KEYS: Record<DiskUsageKind['kind'], ParseKeys> = {
  video: 'diskUsage.kind.video',
  image: 'diskUsage.kind.image',
  audio: 'diskUsage.kind.audio',
  archive: 'diskUsage.kind.archive',
  disk: 'diskUsage.kind.disk',
  document: 'diskUsage.kind.document',
  data: 'diskUsage.kind.data',
  code: 'diskUsage.kind.code',
  other: 'diskUsage.kind.other',
}

// AGE_KEYS는 마지막으로 수정한 때의 구간이다(백엔드 AgeBuckets와 같은 순서).
export const AGE_KEYS: readonly ParseKeys[] = [
  'diskUsage.age.d30',
  'diskUsage.age.y1',
  'diskUsage.age.y2',
  'diskUsage.age.y3',
  'diskUsage.age.y5',
  'diskUsage.age.older',
]

// AGE_OVER_KEYS는 그 구간부터 모두 고른 파일의 요약 문구다.
export const AGE_OVER_KEYS: readonly ParseKeys[] = [
  'diskUsage.ages.all',
  'diskUsage.ages.over30d',
  'diskUsage.ages.over1y',
  'diskUsage.ages.over2y',
  'diskUsage.ages.over3y',
  'diskUsage.ages.over5y',
]

const MIB = 1024 * 1024
// SIZE_CHOICES는 큰 파일 보기의 최소 크기다. 첫 값은 이름을 남기는 모든 파일이다.
export const SIZE_CHOICES: readonly number[] = [0, 10 * MIB, 100 * MIB, 1024 * MIB, 10 * 1024 * MIB]

// shareOf는 전체에서 차지하는 비율(0~100)이다.
export const shareOf = (part: number, whole: number): number => (whole > 0 ? Math.min(100, Math.max(0, (part / whole) * 100)) : 0)

// percentText는 정수 백분율이다. 있지만 1%가 안 되면 "<1%"로 쓴다.
export function percentText(percent: number, lang: string): string {
  return percent > 0 && percent < 1 ? `<${formatPercent(1, lang, 0)}` : formatPercent(percent, lang, 0)
}

const days = (a: Date, b: Date) =>
  Math.round((new Date(b.getFullYear(), b.getMonth(), b.getDate()).getTime() - new Date(a.getFullYear(), a.getMonth(), a.getDate()).getTime()) / 86_400_000)

// whenText는 스캔한 시각이다: 오늘 14:20, 어제 03:10, 11월 30일 09:12, 2025년 8월 3일. time이 false면 올해 안에서도
// 시각을 빼고 날짜만 쓴다.
export function whenText(ms: number, lang: string, now: Date = new Date(), time = true): string {
  const d = new Date(ms)
  if (Number.isNaN(d.getTime())) return ''
  const clock = new Intl.DateTimeFormat(lang, { hour: 'numeric', minute: '2-digit' }).format(d)
  const ago = days(d, now)
  if (ago === 0 || ago === 1) {
    const day = new Intl.RelativeTimeFormat(lang, { numeric: 'auto' }).format(-ago, 'day')
    return time ? `${day} ${clock}` : day
  }
  if (d.getFullYear() !== now.getFullYear()) return new Intl.DateTimeFormat(lang, { year: 'numeric', month: 'short', day: 'numeric' }).format(d)
  const date = new Intl.DateTimeFormat(lang, { month: 'short', day: 'numeric' }).format(d)
  return time ? `${date} ${clock}` : date
}

// deltaText는 증가량이다: +96 GiB, −21 GiB, 0.
export function deltaText(delta: number, lang: string): string {
  if (delta === 0) return '0'
  return `${delta > 0 ? '+' : '−'}${formatBytes(Math.abs(delta), lang)}`
}

export const deltaClass = (delta: number | undefined): string => (!delta ? 'du-mut' : delta > 0 ? 'du-up' : 'du-down')

// blocksScan은 scan이 도는 동안 같은 대상을 새로 스캔할 수 없는지다. 다른 사용자가 자기 권한으로 하는 스캔은 막지 않는다.
export const blocksScan = (s: Pick<DiskUsageScan, 'mine' | 'mode'>): boolean => s.mine || s.mode === 'full'

// scanFor는 대상에서 보일 스캔이다. 여럿이면 내 스캔, 전체 스캔, 다른 사용자의 스캔 순으로 고른다.
export function scanFor<T extends Pick<DiskUsageScan, 'target' | 'mine' | 'mode'>>(scans: readonly T[], target: string): T | undefined {
  const at = scans.filter((s) => s.target === target)
  return at.find((s) => s.mine) ?? at.find((s) => s.mode === 'full') ?? at[0]
}

// scanPercent는 진행률(0~99)이다. 기준 크기를 모르면 null이고, 끝나기 전에는 100이 되지 않는다(지운 파일이나 하드 링크
// 때문에 기준과 집계가 다르다).
export function scanPercent(s: Pick<DiskUsageScan, 'size' | 'used'>): number | null {
  if (!s.used) return null
  return Math.min(99, Math.floor((s.size / s.used) * 100))
}

const ERROR_KEYS: Partial<Record<string, ParseKeys>> = {
  scan_busy: 'diskUsage.errors.busy',
  scan_limit: 'diskUsage.errors.limit',
  scan_unavailable: 'diskUsage.errors.unavailable',
  scan_unsupported: 'diskUsage.errors.unsupported',
  scan_outdated: 'diskUsage.errors.outdated',
  tool_missing: 'diskUsage.errors.toolMissing',
  elevation_not_allowed: 'diskUsage.errors.notAllowed',
  not_found: 'diskUsage.errors.notFound',
  permission_denied: 'diskUsage.errors.denied',
  outside_roots: 'diskUsage.errors.outside',
  helper_unavailable: 'files.errors.helper_unavailable',
  helper_reauth: 'files.errors.helper_reauth',
  helper_busy: 'files.errors.helper_busy',
}

// errorKey는 요청 실패의 문구 키다.
export function errorKey(err: unknown): ParseKeys {
  if (err instanceof ApiError && err.code) return ERROR_KEYS[err.code] ?? 'diskUsage.errors.generic'
  return 'diskUsage.errors.generic'
}

const ENDED_KEYS: Partial<Record<string, ParseKeys>> = {
  security_required: 'diskUsage.ended.security',
  restarted: 'diskUsage.ended.restarted',
  save_failed: 'diskUsage.ended.saveFailed',
  timeout: 'diskUsage.ended.timeout',
  not_found: 'diskUsage.errors.notFound',
  tool_missing: 'diskUsage.errors.toolMissing',
}

// endedKey는 스캔이 중단된 이유의 문구 키다.
export const endedKey = (code: string | undefined): ParseKeys => (code ? ENDED_KEYS[code] : undefined) ?? 'diskUsage.ended.incomplete'

// nodeLabel은 그래프 항목의 이름이다. 이름 없는 묶음은 문구 키로 준다.
export const nodeKey = (n: Pick<DiskUsageNode, 'type'>): ParseKeys | null =>
  n.type === 'small' ? 'diskUsage.item.small' : n.type === 'rest' ? 'diskUsage.item.rest' : null
