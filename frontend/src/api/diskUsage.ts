// 디스크 용량 분석(disk-usage 애드온)의 API. 설계는 .claude/docs/disk-usage.md. 모든 경로는 파일 탐색기의 보안 정책을
// 따르고, 전체 스캔의 결과는 권한 상승 정책의 단계도 거쳐야 한다(security_required).
import { getJSON, postJSON, request } from './client'
import { isArrayOf, isBool, isNum, isObj, isOneOf, isOptional, isStr } from './guards'
import type {
  DiskUsageChildren,
  DiskUsageFiles,
  DiskUsageGroup,
  DiskUsageGrowth,
  DiskUsageKind,
  DiskUsageNode,
  DiskUsageOwner,
  DiskUsagePrefs,
  DiskUsagePrefsRequest,
  DiskUsageRecord,
  DiskUsageRemovedRequest,
  DiskUsageScan,
  DiskUsageScanRequest,
  DiskUsageTarget,
  DiskUsageTargets,
} from './types.gen'

const KINDS = ['disk', 'system', 'share', 'home'] as const
const MODES = ['full', 'own'] as const

export function isDiskUsageRecord(v: unknown): v is DiskUsageRecord {
  return (
    isObj(v) &&
    isStr(v.id) &&
    isStr(v.target) &&
    isStr(v.name) &&
    isOneOf(v.kind, KINDS) &&
    isOneOf(v.mode, MODES) &&
    isStr(v.user) &&
    isOneOf(v.state, ['done', 'stopped', 'interrupted'] as const) &&
    isNum(v.at) &&
    isNum(v.size) &&
    isNum(v.files) &&
    isNum(v.dirs) &&
    isNum(v.unreadable) &&
    isNum(v.stored) &&
    isOptional(v.rescans, (x) => Array.isArray(x))
  )
}

function isScan(v: unknown): v is DiskUsageScan {
  return (
    isObj(v) &&
    isStr(v.id) &&
    isStr(v.target) &&
    isOneOf(v.mode, MODES) &&
    isStr(v.user) &&
    isBool(v.mine) &&
    isOneOf(v.state, ['running', 'done', 'stopped', 'interrupted'] as const) &&
    isNum(v.seconds) &&
    isNum(v.size) &&
    isNum(v.files) &&
    isNum(v.dirs)
  )
}

const isTarget = (v: unknown): v is DiskUsageTarget =>
  isObj(v) &&
  isStr(v.path) &&
  isStr(v.name) &&
  isOneOf(v.kind, KINDS) &&
  isBool(v.full) &&
  isBool(v.own) &&
  isOptional(v.latest, isDiskUsageRecord)

export function isDiskUsageTargets(v: unknown): v is DiskUsageTargets {
  return (
    isObj(v) &&
    isArrayOf(v.targets, isTarget) &&
    Array.isArray(v.detached) &&
    v.detached.every((d) => isObj(d) && isStr(d.target) && isArrayOf(d.ids, isStr) && isDiskUsageRecord(d.latest)) &&
    isArrayOf(v.scans, isScan) &&
    isBool(v.canFull) &&
    isBool(v.admin)
  )
}

// get은 응답의 큰 모양만 확인한다(항목이 수백 개라 하나씩 보지 않는다).
async function get<T>(path: string, ok: (v: unknown) => boolean, signal?: AbortSignal): Promise<T> {
  const data = await getJSON(path, { signal })
  if (!ok(data)) throw new Error(`${path.split('?')[0]}: unexpected response shape`)
  return data as T
}

const hasItems = (v: unknown) => isObj(v) && Array.isArray(v.items)

export function fetchDiskUsageTargets(signal?: AbortSignal): Promise<DiskUsageTargets> {
  return get('/disk-usage/targets', isDiskUsageTargets, signal)
}

export async function startDiskUsageScan(body: DiskUsageScanRequest): Promise<DiskUsageScan> {
  const data = await postJSON('/disk-usage/scans', { body })
  if (!isScan(data)) throw new Error('/disk-usage/scans: unexpected response shape')
  return data
}

export function fetchDiskUsageScan(id: string, signal?: AbortSignal): Promise<DiskUsageScan> {
  return get(`/disk-usage/scans/${encodeURIComponent(id)}`, isScan, signal)
}

export async function stopDiskUsageScan(id: string): Promise<void> {
  await request('DELETE', `/disk-usage/scans/${encodeURIComponent(id)}`)
}

export async function fetchDiskUsageRecords(target: string, signal?: AbortSignal): Promise<DiskUsageRecord[]> {
  const ok = (v: unknown) => isObj(v) && isArrayOf(v.records, isDiskUsageRecord)
  return (await get<{ records: DiskUsageRecord[] }>(`/disk-usage/results?target=${encodeURIComponent(target)}`, ok, signal)).records
}

export async function deleteDiskUsageRecords(ids: readonly string[]): Promise<void> {
  await request('POST', '/disk-usage/results/delete', { body: { ids: [...ids] } })
}

// ResultQuery는 기록을 읽는 요청의 조건이다. 빈 값은 보내지 않는다(빈 확장자 ext는 "확장자 없음"이라 보낸다).
export interface ResultQuery {
  dir?: string
  base?: string
  offset?: number
  limit?: number
  uid?: number
  kind?: string
  ext?: string
  minSize?: number
  minAge?: number
  q?: string
  // sort는 파일 목록이면 oldest, 폴더 안의 항목이면 나머지다. order는 폴더 안의 항목에만 쓴다.
  sort?: 'oldest' | 'size' | 'name' | 'delta' | 'files'
  order?: 'asc' | 'desc'
}

function resultPath(id: string, view: string, query: ResultQuery = {}): string {
  const params = new URLSearchParams()
  for (const [k, v] of Object.entries(query)) if (v !== undefined && (v !== '' || k === 'ext')) params.set(k, String(v))
  const qs = params.toString()
  return `/disk-usage/results/${encodeURIComponent(id)}/${view}${qs ? `?${qs}` : ''}`
}

export function fetchDiskUsageChildren(id: string, query: ResultQuery, signal?: AbortSignal): Promise<DiskUsageChildren> {
  return get(resultPath(id, 'children', query), hasItems, signal)
}

export function fetchDiskUsageMap(id: string, query: ResultQuery, signal?: AbortSignal): Promise<DiskUsageNode> {
  return get(resultPath(id, 'map', query), (v) => isObj(v) && isNum(v.size), signal)
}

export function fetchDiskUsageFiles(id: string, query: ResultQuery, signal?: AbortSignal): Promise<DiskUsageFiles> {
  return get(resultPath(id, 'files', query), hasItems, signal)
}

export function fetchDiskUsageKinds(id: string, query: ResultQuery, signal?: AbortSignal): Promise<DiskUsageKind[]> {
  return get(resultPath(id, 'kinds', query), Array.isArray, signal)
}

export function fetchDiskUsageAges(id: string, signal?: AbortSignal): Promise<DiskUsageGroup[]> {
  return get(resultPath(id, 'ages'), Array.isArray, signal)
}

export function fetchDiskUsageOwners(id: string, query: ResultQuery, signal?: AbortSignal): Promise<DiskUsageOwner[]> {
  return get(resultPath(id, 'owners', query), Array.isArray, signal)
}

export function fetchDiskUsageGrowth(id: string, base: string, signal?: AbortSignal): Promise<DiskUsageGrowth> {
  return get(resultPath(id, 'growth', { base }), hasItems, signal)
}

// reportDiskUsageRemoved는 지우거나 옮긴 항목을 결과에서 빼 달라고 한다. 서버가 없어진 것을 확인한 경로만 뺀다.
export async function reportDiskUsageRemoved(
  id: string,
  paths: readonly string[],
  action: DiskUsageRemovedRequest['action'],
): Promise<DiskUsageRecord> {
  const body: DiskUsageRemovedRequest = { paths: [...paths], action }
  const data = await postJSON(resultPath(id, 'removed'), { body })
  if (!isDiskUsageRecord(data)) throw new Error('/disk-usage/results/{id}/removed: unexpected response shape')
  return data
}

export async function saveDiskUsagePrefs(diskUsage: DiskUsagePrefs): Promise<void> {
  const body: DiskUsagePrefsRequest = { diskUsage }
  await request('PUT', '/preferences/disk-usage', { body })
}
