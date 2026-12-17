// 이미지 보기의 계산(거르기, 찾기, 정렬, 묶기, 삭제 대상, 참조 검사). DOM에 의존하지 않아 node 환경에서 테스트한다.
import type { ParseKeys } from 'i18next'
import type { ComposeImage, ComposeImagesResponse } from '../../api/types.gen'
import type { ConnectionStatus } from '../common/usePolledData'

// WORKBENCH_IMAGES_ROUTE는 OMV 워크벤치의 compose 이미지 페이지다(태그 붙이기, Docker Hub로 올리기는 거기서 한다).
export const WORKBENCH_IMAGES_ROUTE = 'services/compose/images'

export type ImageFilter = 'all' | 'used' | 'unused' | 'updates'

export const IMAGE_FILTERS: readonly ImageFilter[] = ['all', 'used', 'unused', 'updates']

export type ImageSortKey = 'name' | 'usage' | 'update' | 'size' | 'created'

export interface ImageSort {
  key: ImageSortKey
  dir: 'asc' | 'desc'
}

export const DEFAULT_IMAGE_SORT: ImageSort = { key: 'name', dir: 'asc' }

// nextImageSort는 열 머리를 눌렀을 때의 정렬이다. 같은 열이면 방향을 바꾸고, 크기·만든 때는 큰 것·최근 것부터 연다.
export function nextImageSort(sort: ImageSort, key: ImageSortKey): ImageSort {
  if (sort.key === key) return { key, dir: sort.dir === 'asc' ? 'desc' : 'asc' }
  return { key, dir: key === 'size' || key === 'created' ? 'desc' : 'asc' }
}

// MAX_PULL_REFS는 받기 작업 하나에 넣을 수 있는 이미지 수다(백엔드 jobs.MaxSteps와 같다).
export const MAX_PULL_REFS = 200

// UPDATE_LABELS는 업데이트 칸과 상세 정보의 업데이트 확인 상태 문구다.
export const UPDATE_LABELS: Record<ComposeImage['update'], ParseKeys> = {
  current: 'containerManager.images.update.current',
  available: 'containerManager.images.update.available',
  na: 'containerManager.images.update.na',
  checking: 'containerManager.images.update.checking',
  failed: 'containerManager.images.update.failed',
  timeout: 'containerManager.images.update.timeout',
}

const NONE = '<none>'

// ImageListView는 이미지 보기 본문에 그릴 것이다(받는 중, 받지 못함, Docker 정지 안내, 빈 목록, 표).
export type ImageListView = 'loading' | 'failed' | 'stopped' | 'empty' | 'table'

// imageListView는 목록 응답과 요청 상태로 본문을 고른다. 목록을 받은 적이 없는데 요청이 실패하면(서버가 받기 실패를
// 알렸거나 연결이 끊김) 그 전 응답이 받는 중이었어도 받지 못함이다. 목록이 비었으면 Docker가 도는지에 따라 고른다.
export function imageListView(
  data: Pick<ComposeImagesResponse, 'loaded' | 'images' | 'runtimeStopped'> | null,
  status: ConnectionStatus,
): ImageListView {
  if (!data?.loaded) return status === 'disconnected' ? 'failed' : 'loading'
  if (data.images.length > 0) return 'table'
  return data.runtimeStopped ? 'stopped' : 'empty'
}

// withoutLoading은 요청이 실패했을 때 남겨 둘 응답이다. 서버가 아직 받는 중인지 모르므로 받는 중 표시(경과 시간, 이미지마다의
// 업데이트 확인 중)를 뗀다.
export function withoutLoading(data: ComposeImagesResponse | null): ComposeImagesResponse | null {
  if (!data || (!data.loading && !data.images.some((im) => im.update === 'checking'))) return data
  return {
    ...data,
    images: data.images.map((im) => (im.update === 'checking' ? { ...im, update: 'na' } : im)),
    loading: false,
    loadingSince: undefined,
  }
}

// imageKey는 행의 키다. OMV는 저장소:태그마다 한 행이므로 그 값이 행마다 다르다.
export function imageKey(im: Pick<ComposeImage, 'repository' | 'tag'>): string {
  return `${im.repository}:${im.tag}`
}

// isTagged는 태그가 있는 이미지인지다(삭제·상세 정보를 저장소:태그로 한다).
export function isTagged(im: Pick<ComposeImage, 'ref'>): boolean {
  return !!im.ref
}

// isDangling은 docker의 dangling(태그 없는) 이미지인지다. 모두 지우기(태그 없는 이미지)의 대상이 될 수 있다.
export function isDangling(im: Pick<ComposeImage, 'ref' | 'tag'>): boolean {
  return !im.ref || im.tag === NONE
}

export interface NameParts {
  // prefix는 레지스트리·네임스페이스(흐리게 보인다), name은 마지막 경로, tag는 태그다(없으면 null).
  prefix: string
  name: string
  tag: string | null
}

// nameParts는 이미지 이름 칸의 조각이다. 저장소가 없으면 name이 비어 있다.
export function nameParts(im: Pick<ComposeImage, 'repository' | 'tag'>): NameParts {
  const tag = im.tag === NONE || im.tag === '' ? null : im.tag
  if (im.repository === NONE || im.repository === '') return { prefix: '', name: '', tag }
  const i = im.repository.lastIndexOf('/')
  return { prefix: im.repository.slice(0, i + 1), name: im.repository.slice(i + 1), tag }
}

// imageLabel은 확인 대화상자·알림에 쓰는 이름이다(저장소:태그, 없으면 짧은 id).
export function imageLabel(im: Pick<ComposeImage, 'ref' | 'repository' | 'tag' | 'ids'>): string {
  if (im.ref) return im.ref
  const parts = nameParts(im)
  const id = im.ids[0] ? shortId(im.ids[0]) : ''
  return parts.name ? `${im.repository}@${id}` : id
}

// shortId는 이미지 id의 앞 12자리다.
export function shortId(id: string): string {
  return id.replace(/^sha256:/, '').slice(0, 12)
}

// shortDigest는 digest의 앞부분이다(sha256:과 12자리).
export function shortDigest(digest: string): string {
  const [algo, hex] = digest.includes(':') ? digest.split(':', 2) : ['sha256', digest]
  return `${algo}:${hex.slice(0, 12)}`
}

export function matchFilter(im: Pick<ComposeImage, 'inUse' | 'update'>, f: ImageFilter): boolean {
  switch (f) {
    case 'all':
      return true
    case 'used':
      return im.inUse
    case 'unused':
      return !im.inUse
    case 'updates':
      return im.update === 'available'
  }
}

// matchImage는 찾기 칸의 낱말이 저장소·태그·프로젝트·id에 있는지다(대소문자 무시).
export function matchImage(im: ComposeImage, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  const hay = [im.repository, im.tag, ...im.projects, ...im.ids.map(shortId)]
  return hay.some((s) => s.toLowerCase().includes(q))
}

// UPDATE_ORDER는 업데이트 열 정렬 순서다(받을 것, 확인하지 못한 것, 확인 중, 최신, 확인 안 함).
const UPDATE_ORDER: Record<ComposeImage['update'], number> = { available: 0, failed: 1, timeout: 2, checking: 3, current: 4, na: 5 }

type Compare = (a: string, b: string) => number

function compareName(a: ComposeImage, b: ComposeImage, compare: Compare): number {
  // 저장소 없는 이미지·태그 없는 이미지는 뒤로 보낸다.
  const ra = a.repository === NONE ? 1 : 0
  const rb = b.repository === NONE ? 1 : 0
  if (ra !== rb) return ra - rb
  const byRepo = compare(a.repository, b.repository)
  if (byRepo !== 0) return byRepo
  const ta = a.tag === NONE ? 1 : 0
  const tb = b.tag === NONE ? 1 : 0
  if (ta !== tb) return ta - tb
  return compare(a.tag, b.tag)
}

function compareBy(a: ComposeImage, b: ComposeImage, key: ImageSortKey, compare: Compare): number {
  switch (key) {
    case 'name':
      return compareName(a, b, compare)
    case 'usage':
      if (a.inUse !== b.inUse) return a.inUse ? -1 : 1
      return compare(a.projects.join(','), b.projects.join(','))
    case 'update':
      return UPDATE_ORDER[a.update] - UPDATE_ORDER[b.update]
    case 'size':
      return a.size - b.size
    case 'created':
      // RFC 3339 UTC라 문자열 비교가 시각 순서다. 모르는 시각은 가장 오래된 것으로 본다.
      return (a.created ?? '') < (b.created ?? '') ? -1 : (a.created ?? '') > (b.created ?? '') ? 1 : 0
  }
}

// sortImages는 정렬한 새 목록이다. 같으면 이름 순서다.
export function sortImages(list: readonly ComposeImage[], sort: ImageSort, compare: Compare): ComposeImage[] {
  const sign = sort.dir === 'asc' ? 1 : -1
  return [...list].sort((a, b) => sign * compareBy(a, b, sort.key, compare) || compareName(a, b, compare))
}

// sizeIsLowerBound는 행의 크기가 하한인지다. OMV는 같은 저장소:태그의 이미지 여러 개(태그 없는 이미지)를 한 행으로 합칠 때
// 크기에 합계가 아니라 그중 가장 큰 값을 넣는다.
export function sizeIsLowerBound(im: Pick<ComposeImage, 'ids'>): boolean {
  return im.ids.length > 1
}

export interface ImageSummary {
  count: number
  // size는 크기의 합이다(이미지끼리 나눠 쓰는 레이어도 따로 센다). sizeAtLeast면 하한이다(sizeIsLowerBound인 행이 있다).
  size: number
  sizeAtLeast: boolean
  updates: number
}

export function imageSummary(list: readonly ComposeImage[]): ImageSummary {
  return {
    count: list.length,
    size: list.reduce((s, im) => s + im.size, 0),
    sizeAtLeast: list.some(sizeIsLowerBound),
    updates: list.filter((im) => im.update === 'available').length,
  }
}

// ImageGroup은 묶기를 켰을 때의 묶음이다. untagged는 태그 없는 이미지 묶음, 아니면 같은 저장소의 태그들이다.
export interface ImageGroup {
  key: string
  untagged: boolean
  repository: string
  images: ComposeImage[]
  // 묶음 머리 줄의 합친 값.
  inUse: boolean
  projects: string[]
  updates: number
  // size는 크기의 합이고 sizeAtLeast면 하한이다(ImageSummary와 같다).
  size: number
  sizeAtLeast: boolean
  // count는 이미지 수다(태그 없는 묶음은 이미지 id 수).
  count: number
}

// groupImages는 정렬한 목록을 묶는다. 같은 저장소의 태그를 한 묶음으로, 태그 없는 이미지를 따로 한 묶음(맨 뒤)으로 둔다.
// 묶음 순서는 정렬에서 그 묶음의 첫 이미지가 나온 순서다.
export function groupImages(sorted: readonly ComposeImage[]): ImageGroup[] {
  const groups = new Map<string, ImageGroup>()
  for (const im of sorted) {
    const untagged = isDangling(im)
    const key = untagged ? '\0untagged' : im.repository
    let g = groups.get(key)
    if (!g) {
      g = {
        key,
        untagged,
        repository: untagged ? '' : im.repository,
        images: [],
        inUse: false,
        projects: [],
        updates: 0,
        size: 0,
        sizeAtLeast: false,
        count: 0,
      }
      groups.set(key, g)
    }
    g.images.push(im)
    g.inUse ||= im.inUse
    for (const p of im.projects) if (!g.projects.includes(p)) g.projects.push(p)
    if (im.update === 'available') g.updates++
    g.size += im.size
    g.sizeAtLeast ||= sizeIsLowerBound(im)
    g.count += untagged ? Math.max(im.ids.length, 1) : 1
  }
  const out = [...groups.values()]
  for (const g of out) g.projects.sort()
  // 태그 없는 묶음은 맨 뒤다.
  return [...out.filter((g) => !g.untagged), ...out.filter((g) => g.untagged)]
}

export interface RemoveTarget {
  // target은 image-remove의 대상(저장소:태그 또는 이미지 id), label은 보일 이름이다.
  target: string
  label: string
  size: number
}

export interface RemovePlan {
  targets: RemoveTarget[]
  // inUse는 컨테이너(정지 포함)가 써서 지우지 않는 이미지다.
  inUse: ComposeImage[]
}

// removePlan은 고른 이미지의 삭제 계획이다. 컨테이너가 쓰는 이미지는 뺀다(태그 없는 행은 OMV가 id 여럿의 사용 여부를 합친
// 값이므로 하나라도 쓰면 통째로 뺀다. 그 이미지들은 태그 없는 이미지 모두 지우기가 다룬다). 태그 없는 이미지는 id마다 지운다.
export function removePlan(selected: readonly ComposeImage[]): RemovePlan {
  const targets: RemoveTarget[] = []
  const inUse: ComposeImage[] = []
  for (const im of selected) {
    if (im.inUse) {
      inUse.push(im)
      continue
    }
    if (im.ref) {
      targets.push({ target: im.ref, label: im.ref, size: im.size })
      continue
    }
    for (const id of im.ids) {
      const prefix = im.repository === NONE ? '' : `${im.repository}@`
      targets.push({ target: id, label: `${prefix}${shortId(id)}`, size: im.ids.length === 1 ? im.size : 0 })
    }
  }
  return { targets, inUse }
}

export type PruneMode = 'dangling' | 'all'

// pruneCandidates는 모두 지우기가 지울 이미지다(컨테이너가 쓰지 않는 태그 없는 이미지, 또는 쓰지 않는 모든 이미지). 태그 없는
// 행은 OMV가 사용 여부를 합치므로 실제로는 그 일부만 지워질 수 있다.
export function pruneCandidates(list: readonly ComposeImage[], mode: PruneMode): ComposeImage[] {
  return list.filter((im) => !im.inUse && (mode === 'all' || isDangling(im)))
}

// pruneTotal은 지울 이미지 수와 크기다. 태그 없는 이미지를 합친 행은 id마다 세고, 같은 이미지에 붙은 여러 태그는 한 번만 센다.
// 합친 행이 들어 있으면 크기는 하한이다(sizeAtLeast).
export function pruneTotal(targets: readonly ComposeImage[]): { count: number; size: number; sizeAtLeast: boolean } {
  const seen = new Set<string>()
  let count = 0
  let size = 0
  let sizeAtLeast = false
  for (const im of targets) {
    const fresh = im.ids.filter((id) => !seen.has(id))
    if (im.ids.length > 0 && fresh.length === 0) continue
    for (const id of fresh) seen.add(id)
    count += Math.max(fresh.length, 1)
    size += im.size
    sizeAtLeast ||= sizeIsLowerBound(im)
  }
  return { count, size, sizeAtLeast }
}

export interface PruneResult {
  // deleted는 지운 이미지 수다. 지운 것은 있는데 지우기 전 목록의 이미지와 하나도 맞지 않으면 null(모름)이다.
  deleted: number | null
  untagged: number
  reclaimed: string | null
}

const bareID = (id: string) => id.trim().toLowerCase().replace(/^sha256:/, '')

// pruneResult는 docker image prune 출력에서 지운 이미지 수, 뗀 태그(untagged:) 줄 수, 되찾은 공간을 읽는다. docker는
// 지운 이미지와 함께 지운 레이어도 "deleted:" 줄로 적으므로, 지우기 전 목록에 있던 이미지 id(known)와 맞는 줄만 이미지로
// 센다. 목록을 받은 뒤에 생긴 이미지는 세지 못한다.
export function pruneResult(output: string, known: Iterable<string>): PruneResult {
  const ids = new Set([...known].map(bareID))
  let deleted = 0
  let deletedLines = 0
  let untagged = 0
  let reclaimed: string | null = null
  for (const line of output.split('\n')) {
    const s = line.trim()
    const d = /^deleted:\s*(\S+)/i.exec(s)
    if (d) {
      deletedLines++
      if (ids.has(bareID(d[1]))) deleted++
    } else if (/^untagged:\s/i.test(s)) untagged++
    const m = /^Total reclaimed space:\s*(\S+)/.exec(s)
    if (m) reclaimed = m[1]
  }
  return { deleted: deleted === 0 && deletedLines > 0 ? null : deleted, untagged, reclaimed }
}

// 이미지 참조 문법(docker distribution/reference, 백엔드 images_ref.go와 같다).
const REF_ALNUM = '[a-z0-9]+'
const REF_SEP = '(?:[._]|__|-+)'
const REF_PATH = `${REF_ALNUM}(?:${REF_SEP}${REF_ALNUM})*`
const REF_DOMAIN_PART = '(?:[a-zA-Z0-9]|[a-zA-Z0-9][a-zA-Z0-9-]*[a-zA-Z0-9])'
const REF_DOMAIN = `${REF_DOMAIN_PART}(?:\\.${REF_DOMAIN_PART})*(?::[0-9]+)?`
const REF_TAG = '[\\w][\\w.-]{0,127}'
const REF_DIGEST = '[A-Za-z][A-Za-z0-9]*(?:[-_+.][A-Za-z][A-Za-z0-9]*)*:[0-9a-fA-F]{32,}'
const REFERENCE = new RegExp(
  `^((?:${REF_DOMAIN}/)?(${REF_PATH}(?:/${REF_PATH})*))(?::(${REF_TAG}))?(?:@(${REF_DIGEST}))?$`,
)
// MAX_NAME은 저장소 이름(레지스트리 포함)의 최대 길이다.
const MAX_NAME = 255

export type ReferenceError = 'empty' | 'uppercase' | 'tooLong' | 'invalid'

// referenceError는 받을 이미지 참조의 형식 오류다. 맞으면 null이다. 저장소 경로에 대문자가 있으면 따로 알린다(docker가
// 레지스트리로 읽는 첫 칸은 대문자를 쓸 수 있다).
export function referenceError(input: string): ReferenceError | null {
  const s = input.trim()
  if (s === '') return 'empty'
  const m = REFERENCE.exec(s)
  if (m) return m[1].length > MAX_NAME ? 'tooLong' : null
  const lowered = lowerPath(s)
  if (lowered !== s && REFERENCE.test(lowered)) return 'uppercase'
  return 'invalid'
}

// lowerPath는 참조의 저장소 경로(레지스트리·태그·digest를 뺀 부분)를 소문자로 바꾼다.
function lowerPath(s: string): string {
  const at = s.indexOf('@')
  const ref = at >= 0 ? s.slice(0, at) : s
  const rest = at >= 0 ? s.slice(at) : ''
  const slash = ref.indexOf('/')
  const first = slash >= 0 ? ref.slice(0, slash) : ''
  // docker는 첫 칸에 '.'·':'가 있거나 localhost이거나 대문자가 있으면 레지스트리로 읽는다.
  const domain = slash >= 0 && (/[.:]/.test(first) || first === 'localhost') ? first + '/' : ''
  const path = ref.slice(domain.length)
  const colon = path.lastIndexOf(':')
  const name = colon >= 0 ? path.slice(0, colon) : path
  const tag = colon >= 0 ? path.slice(colon) : ''
  return domain + name.toLowerCase() + tag + rest
}

// pullRefs는 고른 이미지 중 다시 받을 수 있는 이미지의 참조다(같은 참조는 한 번).
export function pullRefs(selected: readonly ComposeImage[]): string[] {
  const out: string[] = []
  for (const im of selected) if (im.pullRef && !out.includes(im.pullRef)) out.push(im.pullRef)
  return out
}

// usersOf는 참조들을 쓰는 프로젝트 이름이다(받기 전 목록에서 찾는다. 받은 뒤에는 새 이미지를 아직 쓰지 않는다).
export function usersOf(list: readonly ComposeImage[], refs: readonly string[]): string[] {
  const out: string[] = []
  for (const im of list) {
    if (!im.pullRef || !refs.includes(im.pullRef)) continue
    for (const p of im.projects) if (!out.includes(p)) out.push(p)
  }
  return out.sort()
}
