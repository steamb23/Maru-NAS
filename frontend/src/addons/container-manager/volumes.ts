// 볼륨 보기(시안 V2)의 계산: 프로젝트 추정, 사용 여부로 나누기, 찾기·정렬, 크기 막대, 요약, 새 볼륨 입력 검사와 Docker에
// 넘길 옵션, 정리 대상·결과. DOM에 의존하지 않아 node 환경에서 테스트한다.
import type { ParseKeys } from 'i18next'
import type { ComposeProject, ComposeVolume, ComposeVolumeInput } from '../../api/types.gen'
import { actionErrorKey } from '../common/actionErrors'
import type { ActionErrorCode } from '../common/actionState'

// VolumeAction은 볼륨 구역의 조작이다. 백엔드 volumes.go의 Decls와 같은 이름이어야 한다.
export type VolumeAction = 'volume-create' | 'volume-remove' | 'volume-inspect' | 'volume-prune'

// VOLUME_CONFIRMS는 실행 전에 확인을 묻는 조작이다(manifest의 confirm과 같아야 한다). 확인은 볼륨 페이지가 묻는다.
export const VOLUME_CONFIRMS: readonly VolumeAction[] = ['volume-remove', 'volume-prune']

type Info = Pick<ComposeVolume, 'name' | 'containers' | 'anonymous'>

// inUse는 볼륨을 쓰는 컨테이너가 있는지다(정지된 컨테이너 포함). 쓰는 볼륨은 docker가 지우지 않는다.
export function inUse(v: Pick<ComposeVolume, 'containers'>): boolean {
  return v.containers.length > 0
}

// VOLUME_NAME은 백엔드가 조작 대상으로 받는 이름 형식이다(volumes.go의 volumeNamePattern). 다른 이름은 조작하지 않는다.
const VOLUME_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,254}$/

export function actionableName(name: string): boolean {
  return VOLUME_NAME.test(name)
}

// ANONYMOUS_SHORT는 이름 없는 볼륨(64자리 16진수)을 표에 줄여 보일 길이다.
const ANONYMOUS_SHORT = 12

// shortName은 표에 보일 이름이다. 이름 없는 볼륨은 앞 12자리에 …를 붙인다.
export function shortName(v: Pick<ComposeVolume, 'name' | 'anonymous'>): string {
  return v.anonymous ? `${v.name.slice(0, ANONYMOUS_SHORT)}…` : v.name
}

// volumeProject는 이름 앞부분(<프로젝트>_)이 아는 프로젝트와 맞는 프로젝트다(docker compose가 붙이는 이름). 둘 이상
// 맞으면 이름이 긴 프로젝트다(a_b_data는 a보다 a_b).
export function volumeProject<P extends Pick<ComposeProject, 'name'>>(name: string, projects: readonly P[]): P | undefined {
  let best: P | undefined
  for (const p of projects) {
    if (p.name !== '' && name.startsWith(`${p.name}_`) && name.length > p.name.length + 1) {
      if (!best || p.name.length > best.name.length) best = p
    }
  }
  return best
}

// VolumeGroup은 나누기를 켰을 때의 묶음이다: 사용 중, 사용 안 함·이름 있음, 사용 안 함·이름 없음.
export type VolumeGroup = 'used' | 'unusedNamed' | 'unusedAnonymous'

export const VOLUME_GROUPS: readonly VolumeGroup[] = ['used', 'unusedNamed', 'unusedAnonymous']

export function volumeGroup(v: Info): VolumeGroup {
  if (inUse(v)) return 'used'
  return v.anonymous ? 'unusedAnonymous' : 'unusedNamed'
}

// groupVolumes는 list를 묶음 순서로 나눈다. 묶음 안의 순서는 list의 순서이고 빈 묶음은 뺀다.
export function groupVolumes<T extends Info>(list: readonly T[]): { group: VolumeGroup; volumes: T[] }[] {
  return VOLUME_GROUPS.map((group) => ({ group, volumes: list.filter((v) => volumeGroup(v) === group) })).filter(
    (g) => g.volumes.length > 0,
  )
}

// SizeTotals는 볼륨 여럿의 크기 합이다. unknown은 크기를 모르는 볼륨 수다(합에 들어가지 않는다).
export interface SizeTotals {
  count: number
  size: number
  unknown: number
}

export function sizeTotals(list: readonly Pick<ComposeVolume, 'size'>[]): SizeTotals {
  let size = 0
  let unknown = 0
  for (const v of list) {
    if (v.size === undefined) unknown++
    else size += v.size
  }
  return { count: list.length, size, unknown }
}

// VolumeSummary는 머리글의 요약이다.
export interface VolumeSummary {
  count: number
  size: number
  unused: number
}

export function volumeSummary(list: readonly ComposeVolume[]): VolumeSummary {
  return { count: list.length, size: sizeTotals(list).size, unused: list.filter((v) => !inUse(v)).length }
}

// sizePercent는 크기 막대의 길이(0~100)다. 가장 큰 볼륨이 100이다.
export function sizePercent(size: number, max: number): number {
  if (max <= 0 || size <= 0) return 0
  return Math.min(100, (size / max) * 100)
}

// maxSize는 크기를 아는 볼륨 중 가장 큰 크기다.
export function maxSize(list: readonly Pick<ComposeVolume, 'size'>[]): number {
  return list.reduce((m, v) => Math.max(m, v.size ?? 0), 0)
}

// matchVolume은 찾기 칸의 낱말이 이름·쓰는 컨테이너·드라이버·프로젝트 중 하나에 들어 있는지다(대소문자 무시).
export function matchVolume(v: Pick<ComposeVolume, 'name' | 'containers' | 'driver'>, query: string, project = ''): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return [v.name, v.driver, project, ...v.containers].some((f) => f.toLowerCase().includes(q))
}

// VolumeSortKey는 표에서 정렬할 수 있는 열이다.
export type VolumeSortKey = 'name' | 'size' | 'containers' | 'driver'
export type SortDir = 'asc' | 'desc'

export interface VolumeSort {
  key: VolumeSortKey
  dir: SortDir
}

// DEFAULT_VOLUME_SORT는 페이지를 열 때의 정렬이다. 큰 볼륨이 위에 온다(시안 V2).
export const DEFAULT_VOLUME_SORT: VolumeSort = { key: 'size', dir: 'desc' }

// nextVolumeSort는 열 머리글을 눌렀을 때의 정렬이다. 같은 열이면 방향을 바꾸고, 다른 열이면 그 열의 기본 방향이다(크기는
// 큰 것부터, 나머지는 오름차순).
export function nextVolumeSort(cur: VolumeSort, key: VolumeSortKey): VolumeSort {
  if (cur.key === key) return { key, dir: cur.dir === 'asc' ? 'desc' : 'asc' }
  return { key, dir: key === 'size' ? 'desc' : 'asc' }
}

// sortVolumes는 sort로 정렬한 새 목록이다. 방향은 기준 값에만 적용하고 같으면 언제나 이름 오름차순이다. 값이 없는 행
// (크기를 모름, 쓰는 컨테이너 없음)은 방향과 무관하게 뒤에 둔다.
export function sortVolumes<T extends Pick<ComposeVolume, 'name' | 'size' | 'containers' | 'driver'>>(
  list: readonly T[],
  sort: VolumeSort,
  compare: (a: string, b: string) => number,
): T[] {
  const sign = sort.dir === 'asc' ? 1 : -1
  const value = (v: T): string | number | null => {
    switch (sort.key) {
      case 'name':
        return v.name
      case 'size':
        return v.size ?? null
      case 'containers':
        return v.containers[0] ?? null
      case 'driver':
        return v.driver || null
    }
  }
  const raw = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0)
  const byName = (a: T, b: T) => compare(a.name, b.name) || raw(a.name, b.name)
  const keyed = list.map((v) => ({ v, k: value(v) }))
  keyed.sort((a, b) => {
    if (sort.key === 'name') return sign * byName(a.v, b.v)
    if (a.k === null || b.k === null) {
      if (a.k !== b.k) return a.k === null ? 1 : -1
    } else {
      const d = typeof a.k === 'number' && typeof b.k === 'number' ? a.k - b.k : compare(String(a.k), String(b.k))
      if (d !== 0) return sign * d
    }
    return byName(a.v, b.v)
  })
  return keyed.map((x) => x.v)
}

// pruneTargets는 docker volume prune(Docker 23 이상)이 지울 것으로 짐작하는 볼륨이다: 쓰는 컨테이너가 없는 이름 없는 볼륨.
export function pruneTargets<T extends Info>(list: readonly T[]): T[] {
  return list.filter((v) => volumeGroup(v) === 'unusedAnonymous')
}

// volumeErrorKey는 볼륨 삭제·정리가 실패한 이유의 문구다. docker가 거절했으면(compose_rejected) 화면이 docker 출력을
// 함께 보인다.
export function volumeErrorKey(code: ActionErrorCode): ParseKeys {
  return code === 'compose_rejected' ? 'containerManager.volumes.rejected' : actionErrorKey(code)
}

// PruneResult는 docker volume prune의 결과 요약이다.
export interface VolumePruneResult {
  // 지운 볼륨 수
  count: number
  // 되찾은 공간(docker가 쓴 문구 그대로, 예: 1.8GB). 없으면 null이다.
  reclaimed: string | null
}

// volumePruneResult는 docker volume prune 출력에서 "Deleted Volumes:" 아래의 이름 줄과 되찾은 공간을 읽는다.
export function volumePruneResult(output: string): VolumePruneResult {
  let count = 0
  let reclaimed: string | null = null
  let inList = false
  for (const line of output.split('\n')) {
    const s = line.trim()
    const m = /^Total reclaimed space:\s*(\S+)/.exec(s)
    if (m) {
      reclaimed = m[1]
      inList = false
    } else if (/^Deleted Volumes:$/.test(s)) {
      inList = true
    } else if (s === '') {
      inList = false
    } else if (inList) {
      count++
    }
  }
  return { count, reclaimed }
}

// 새 볼륨 양식(시안 V3).

export type RemoteKind = 'nfs' | 'cifs'

export interface VolumeForm {
  name: string
  // remote는 "원격 공유 연결"이 켜져 있는지다.
  remote: boolean
  kind: RemoteKind
  server: string
  // path는 NFS 서버가 내보낸 경로다.
  path: string
  // share는 CIFS 공유 이름이다.
  share: string
  username: string
  password: string
  options: string
}

export const EMPTY_VOLUME_FORM: VolumeForm = {
  name: '',
  remote: false,
  kind: 'nfs',
  server: '',
  path: '',
  share: '',
  username: '',
  password: '',
  options: '',
}

export type FormField = 'name' | 'server' | 'path' | 'share' | 'username' | 'password' | 'options'

// FormError는 입력칸 아래에 보일 오류다(containerManager.volumes.create.errors.<값>).
export type FormError =
  | 'nameInvalid'
  | 'nameTaken'
  | 'serverInvalid'
  | 'pathInvalid'
  | 'shareInvalid'
  | 'usernameInvalid'
  | 'passwordComma'
  | 'passwordInvalid'
  | 'optionsInvalid'
  | 'optionsReserved'

export interface FormCheck {
  // errors는 칸마다 보일 오류다. 비어 있는 필수 칸은 오류로 보이지 않지만 ok는 false다.
  errors: Partial<Record<FormField, FormError>>
  ok: boolean
}

// 백엔드(volumes_create.go)와 같은 규칙이다. 백엔드가 다시 검사한다.
const NEW_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{1,127}$/
const HOST_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/
const IPV6 = /^[0-9A-Fa-f:.]+$/
// IPV4는 netip.ParseAddr가 읽는 IPv4 주소다(네 칸, 0~255, 앞자리 0 없음).
const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/
const MOUNT_OPTION = /^([A-Za-z0-9_.-]+)(?:=[^\s,"'\\]+)?$/
const RESERVED_OPTIONS = ['addr', 'username', 'user', 'password', 'pass']
const SHARE_FORBIDDEN = /["/\\[\]:|<>+=;,*?]/
// 제어 문자(백엔드가 거절한다).
// oxlint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/

const MAX_SERVER = 253
const MAX_PATH = 1024
const MAX_SHARE = 80
const MAX_CREDENTIAL = 256
const MAX_OPTIONS = 1024

// byteLength는 UTF-8 바이트 수다(백엔드는 길이를 바이트로 센다).
const encoder = new TextEncoder()
export function byteLength(s: string): number {
  return encoder.encode(s).length
}

export function validNewVolumeName(name: string): boolean {
  return NEW_NAME.test(name)
}

// validServer는 IP 주소나 호스트 이름인지다. IPv6는 모양만 보고 백엔드가 읽어서 확인한다. 마지막 칸이 숫자뿐이면
// IPv4 주소여야 한다(192.0.2.010, 999.1.1.1은 받지 않는다).
export function validServer(s: string): boolean {
  if (s === '' || s.length > MAX_SERVER) return false
  if (s.includes(':')) return IPV6.test(s)
  const labels = s.split('.')
  if (/^\d+$/.test(labels[labels.length - 1])) return IPV4.test(s)
  return labels.every((label) => HOST_LABEL.test(label))
}

// cleanOptions는 더 넘길 마운트 옵션을 다듬어 쉼표로 잇는다(빈 항목은 버린다). 잘못되면 그 이유다.
export function cleanOptions(s: string): { value: string; error: FormError | null } {
  if (byteLength(s) > MAX_OPTIONS) return { value: '', error: 'optionsInvalid' }
  const out: string[] = []
  for (const raw of s.split(',')) {
    const opt = raw.trim()
    if (opt === '') continue
    const m = MOUNT_OPTION.exec(opt)
    if (!m || CONTROL.test(opt)) return { value: '', error: 'optionsInvalid' }
    if (RESERVED_OPTIONS.includes(m[1].toLowerCase())) return { value: '', error: 'optionsReserved' }
    out.push(opt)
  }
  return { value: out.join(','), error: null }
}

// checkVolumeForm은 새 볼륨 양식을 검사한다. existing은 지금 있는 볼륨 이름이다(같은 이름이면 docker가 새로 만들지 않는다).
export function checkVolumeForm(f: VolumeForm, existing: readonly string[]): FormCheck {
  const errors: FormCheck['errors'] = {}
  let ok = true
  const name = f.name.trim()
  if (name === '') ok = false
  else if (!validNewVolumeName(name)) errors.name = 'nameInvalid'
  else if (existing.includes(name)) errors.name = 'nameTaken'
  if (f.remote) {
    const server = f.server.trim()
    if (server === '') ok = false
    else if (!validServer(server)) errors.server = 'serverInvalid'
    if (f.kind === 'nfs') {
      const path = f.path.trim()
      if (path === '') ok = false
      else if (!path.startsWith('/') || byteLength(path) > MAX_PATH || CONTROL.test(path)) errors.path = 'pathInvalid'
    } else {
      const share = f.share.trim()
      if (share === '') ok = false
      else if (byteLength(share) > MAX_SHARE || SHARE_FORBIDDEN.test(share) || CONTROL.test(share)) errors.share = 'shareInvalid'
      const user = f.username.trim()
      if (byteLength(user) > MAX_CREDENTIAL || user.includes(',') || CONTROL.test(user)) errors.username = 'usernameInvalid'
      if (f.password.includes(',')) errors.password = 'passwordComma'
      else if (byteLength(f.password) > MAX_CREDENTIAL || CONTROL.test(f.password)) errors.password = 'passwordInvalid'
    }
    const opts = cleanOptions(f.options)
    if (opts.error) errors.options = opts.error
  }
  return { errors, ok: ok && Object.keys(errors).length === 0 }
}

// volumeInput은 조작에 보낼 입력이다(이름은 대상으로 따로 보낸다). 쓰지 않는 칸은 비운다.
export function volumeInput(f: VolumeForm): ComposeVolumeInput {
  const empty: ComposeVolumeInput = { remote: '', server: '', path: '', share: '', username: '', password: '', options: '' }
  if (!f.remote) return empty
  const base = { ...empty, remote: f.kind, server: f.server.trim(), options: cleanOptions(f.options).value }
  return f.kind === 'nfs'
    ? { ...base, path: f.path.trim() }
    : { ...base, share: f.share.trim(), username: f.username.trim(), password: f.password }
}

// MASK는 미리보기에서 비밀번호 자리에 보이는 값이다.
export const MASK = '••••••'

// dockerOptions는 "Docker에 넘길 옵션" 미리보기의 줄이다(백엔드가 setVolume에 넘기는 --opt와 같다). 비밀번호는 가린다.
// 원격 공유가 아니면 빈 목록이다.
export function dockerOptions(f: VolumeForm): string[] {
  if (!f.remote) return []
  const input = volumeInput(f)
  const o = [`addr=${input.server}`]
  let device: string
  if (input.remote === 'nfs') {
    device = `:${input.path}`
  } else {
    device = `//${input.server}/${input.share}`
    if (input.username) o.push(`username=${input.username}`)
    if (input.password) o.push(`password=${MASK}`)
  }
  if (input.options) o.push(input.options)
  return [`type=${input.remote}`, `device=${device}`, `o=${o.join(',')}`]
}
