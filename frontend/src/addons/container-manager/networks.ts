// 네트워크 보기의 순수 함수: 거르기·찾기·정렬, 프로젝트 추정, 요약 수, 새 네트워크 입력 검사(백엔드 networks_input.go와 같은
// 규칙), 모두 지우기의 대상과 결과 읽기. DOM에 의존하지 않아 node 환경에서 테스트한다.
import type { ParseKeys } from 'i18next'
import { ApiError } from '../../api/client'
import type { ComposeNetwork, ComposeNetworkInput, ComposeNetworkMember } from '../../api/types.gen'
import { actionErrorKey } from '../common/actionErrors'

// NetworkAction은 네트워크 보기의 조작(백엔드 manifest의 이름)이다.
export type NetworkAction =
  | 'network-create'
  | 'network-remove'
  | 'network-inspect'
  | 'network-connect'
  | 'network-disconnect'
  | 'network-prune'

// NETWORK_CONFIRMS는 조작마다 실행 전에 확인을 묻는지다(manifest의 Confirm과 같아야 한다. 테스트가 비교한다).
export const NETWORK_CONFIRMS: Readonly<Record<NetworkAction, boolean>> = {
  'network-create': false,
  'network-remove': true,
  'network-inspect': false,
  'network-connect': false,
  'network-disconnect': false,
  'network-prune': true,
}

// 연결된 컨테이너 중 docker 연결(endpoint)이 살아 있는 상태. 나머지는 정지된 것으로 본다.
const ACTIVE_STATES: readonly ComposeNetworkMember['state'][] = ['running', 'paused', 'restarting']

export function isActiveMember(m: Pick<ComposeNetworkMember, 'state'>): boolean {
  return ACTIVE_STATES.includes(m.state)
}

type Net = Pick<ComposeNetwork, 'name' | 'builtin' | 'members'>

// isUnused는 지울 수 있고 연결된 컨테이너가 없는 네트워크인지다(기본 네트워크는 늘 있으므로 세지 않는다).
export function isUnused(nw: Net): boolean {
  return !nw.builtin && nw.members.length === 0
}

// isRemovable은 삭제를 보낼 수 있는 네트워크인지다. 컨테이너가 연결돼 있으면 정지돼 있어도 막는다(백엔드도 같다).
export function isRemovable(nw: Net): boolean {
  return isUnused(nw)
}

// isBlocked는 연결된 컨테이너 때문에 삭제할 수 없는 네트워크인지다.
export function isBlocked(nw: Net): boolean {
  return !nw.builtin && nw.members.length > 0
}

// removePlan은 고른 네트워크를 지울 것(ok)과 연결된 컨테이너 때문에 빼는 것(blocked)으로 나눈다.
// 기본 네트워크는 어느 쪽에도 넣지 않는다(고를 수 없다).
export function removePlan<T extends Net>(selected: readonly T[]): { ok: T[]; blocked: T[] } {
  return { ok: selected.filter(isRemovable), blocked: selected.filter(isBlocked) }
}

// canConnect는 컨테이너를 연결·끊을 수 있는 네트워크인지다(host·none은 docker가 받지 않는다).
export function canConnect(nw: Pick<ComposeNetwork, 'name'>): boolean {
  return nw.name !== 'host' && nw.name !== 'none'
}

export function stoppedCount(nw: Pick<ComposeNetwork, 'members'>): number {
  return nw.members.filter((m) => !isActiveMember(m)).length
}

export type NetworkFilter = 'all' | 'used' | 'unused'

export const NETWORK_FILTERS: readonly NetworkFilter[] = ['all', 'used', 'unused']

export function matchNetworkFilter(nw: Net, filter: NetworkFilter): boolean {
  if (filter === 'used') return nw.members.length > 0
  if (filter === 'unused') return isUnused(nw)
  return true
}

// matchNetwork는 찾기 칸의 글자가 이름, 드라이버, 상위 인터페이스, 서브넷, 게이트웨이, 연결된 컨테이너 이름에 있는지다.
export function matchNetwork(
  nw: Pick<ComposeNetwork, 'name' | 'driver' | 'parent' | 'subnets' | 'gateways' | 'members'>,
  query: string,
): boolean {
  const q = query.trim().toLowerCase()
  if (q === '') return true
  const fields = [nw.name, nw.driver, nw.parent ?? '', ...nw.subnets, ...nw.gateways, ...nw.members.map((m) => m.name)]
  return fields.some((f) => f.toLowerCase().includes(q))
}

export type NetworkSortKey = 'name' | 'driver' | 'subnet' | 'members'
export type SortDir = 'asc' | 'desc'

export interface NetworkSort {
  key: NetworkSortKey
  dir: SortDir
}

export const DEFAULT_NETWORK_SORT: NetworkSort = { key: 'name', dir: 'asc' }

// nextNetworkSort는 열 머리글을 눌렀을 때의 정렬이다. 같은 열이면 방향을 바꾸고, 연결된 컨테이너 수는 많은 것부터 연다.
export function nextNetworkSort(cur: NetworkSort, key: NetworkSortKey): NetworkSort {
  if (cur.key === key) return { key, dir: cur.dir === 'asc' ? 'desc' : 'asc' }
  return { key, dir: key === 'members' ? 'desc' : 'asc' }
}

// subnetKey는 서브넷 정렬 값이다. IPv4 서브넷이 IPv6보다 앞이고, 서브넷이 없으면 null이다.
function subnetKey(nw: Pick<ComposeNetwork, 'subnets'>): { v6: boolean; addr: bigint; bits: number } | null {
  for (const v6 of [false, true]) {
    for (const s of nw.subnets) {
      const p = parseCIDR(s, v6, false)
      if (p) return { v6, addr: p.addr, bits: p.bits }
    }
  }
  return null
}

// sortNetworks는 표의 정렬이다. 값이 같으면 이름 순서이고, 서브넷이 없는 네트워크는 방향과 관계없이 뒤에 둔다.
export function sortNetworks<T extends ComposeNetwork>(
  list: readonly T[],
  sort: NetworkSort,
  compare: (a: string, b: string) => number,
): T[] {
  const sign = sort.dir === 'asc' ? 1 : -1
  const keys = new Map(list.map((nw) => [nw.name, sort.key === 'subnet' ? subnetKey(nw) : null]))
  return [...list].sort((a, b) => {
    let c = 0
    switch (sort.key) {
      case 'driver':
        c = compare(a.driver, b.driver)
        break
      case 'members':
        c = a.members.length - b.members.length
        break
      case 'subnet': {
        const ka = keys.get(a.name) ?? null
        const kb = keys.get(b.name) ?? null
        if (!ka || !kb) {
          if (ka || kb) return ka ? -1 : 1
          break
        }
        c = ka.v6 !== kb.v6 ? (ka.v6 ? 1 : -1) : ka.addr !== kb.addr ? (ka.addr < kb.addr ? -1 : 1) : ka.bits - kb.bits
        break
      }
      case 'name':
        break
    }
    if (c !== 0) return c * sign
    return compare(a.name, b.name) * (sort.key === 'name' ? sign : 1)
  })
}

// guessProject는 이름 앞부분이 "<프로젝트>_"인 프로젝트 이름이다(docker compose가 만든 네트워크의 이름). 여럿이 맞으면 가장
// 긴 이름이고, 기본 네트워크와 맞는 프로젝트가 없으면 null이다. 이름만 보고 추정하므로 화면에서 추정이라고 밝힌다.
export function guessProject(nw: Pick<ComposeNetwork, 'name' | 'builtin'>, projects: readonly string[]): string | null {
  if (nw.builtin) return null
  let best: string | null = null
  for (const p of projects) {
    if (p !== '' && nw.name.length > p.length + 1 && nw.name.startsWith(`${p}_`) && (!best || p.length > best.length)) {
      best = p
    }
  }
  return best
}

// networkCounts는 사이드바의 수와 머리글 요약의 수다.
export function networkCounts(list: readonly Net[]): { count: number; unused: number } {
  return { count: list.length, unused: list.filter(isUnused).length }
}

// mayBeLive는 docker 연결이 살아 있을 수 있는 컨테이너인지다. 상태를 모르면(컨테이너 목록을 받지 못함) 살아 있는 것으로
// 보고, IP가 있으면(getNetworks는 실행 중인 컨테이너에만 IP를 붙인다) 상태가 정지여도 살아 있는 것으로 본다.
function mayBeLive(m: Pick<ComposeNetworkMember, 'state' | 'ipAddress'>): boolean {
  return isActiveMember(m) || m.state === 'unknown' || !!m.ipAddress
}

// pruneTargets는 docker network prune이 지울 것으로 보이는 네트워크다. docker는 살아 있는 연결이 없는 네트워크를 지우므로
// 정지된 컨테이너만 연결된 네트워크도 들어간다.
export function pruneTargets<T extends Net>(list: readonly T[]): T[] {
  return list.filter((nw) => !nw.builtin && !nw.members.some(mayBeLive))
}

// pruneWarnings는 pruneTargets 가운데 정지된 컨테이너가 연결된 네트워크다(지우면 그 컨테이너가 다시 시작하지 못할 수 있다).
export function pruneWarnings<T extends Net>(list: readonly T[]): T[] {
  return pruneTargets(list).filter((nw) => nw.members.length > 0)
}

// prunedNetworks는 docker network prune 출력에서 지운 네트워크 이름이다("Deleted Networks:" 다음 줄들).
export function prunedNetworks(output: string): string[] {
  const out: string[] = []
  let inList = false
  for (const line of output.split('\n')) {
    const s = line.trim()
    if (/^Deleted Networks:$/i.test(s)) {
      inList = true
      continue
    }
    if (!inList || s === '') continue
    if (NETWORK_NAME.test(s)) out.push(s)
    else inList = false
  }
  return out
}

// 주소 읽기. Go의 net/netip와 같게 읽는다: IPv4는 점 네 개의 10진수(앞자리 0 없음), IPv6은 16진수 묶음과 "::"(끝에 IPv4
// 표기 가능). 영역(%eth0)은 받지 않는다. 값은 bigint다.

const IPV4_PART = /^(0|[1-9][0-9]{0,2})$/

// parseIPv4는 s를 IPv4 주소로 읽는다. 아니면 null이다.
export function parseIPv4(s: string): bigint | null {
  const parts = s.split('.')
  if (parts.length !== 4) return null
  let v = 0n
  for (const p of parts) {
    if (!IPV4_PART.test(p)) return null
    const n = Number(p)
    if (n > 255) return null
    v = (v << 8n) | BigInt(n)
  }
  return v
}

const IPV6_GROUP = /^[0-9A-Fa-f]{1,4}$/

// parseIPv6은 s를 IPv6 주소로 읽는다. IPv4에 대응한 주소(::ffff:a.b.c.d)와 영역은 받지 않는다. 아니면 null이다.
export function parseIPv6(s: string): bigint | null {
  if (s.includes('%')) return null
  const lastColon = s.lastIndexOf(':')
  if (lastColon < 0) return null
  let text = s
  const tail = s.slice(lastColon + 1)
  if (tail.includes('.')) {
    const v4 = parseIPv4(tail)
    if (v4 === null) return null
    text = `${s.slice(0, lastColon + 1)}${(v4 >> 16n).toString(16)}:${(v4 & 0xffffn).toString(16)}`
  }
  const halves = text.split('::')
  if (halves.length > 2) return null
  const groups = (h: string) => (h === '' ? [] : h.split(':'))
  const head = groups(halves[0])
  const rest = halves.length === 2 ? groups(halves[1]) : []
  if (![...head, ...rest].every((g) => IPV6_GROUP.test(g))) return null
  if (halves.length === 1 ? head.length !== 8 : head.length + rest.length > 7) return null
  const all = [...head, ...Array<string>(8 - head.length - rest.length).fill('0'), ...rest]
  let v = 0n
  for (const g of all) v = (v << 16n) | BigInt(parseInt(g, 16))
  // IPv4에 대응한 주소(앞 80비트 0, 다음 16비트 1)
  if (v >> 32n === 0xffffn) return null
  return v
}

export interface Prefix {
  v6: boolean
  addr: bigint
  bits: number
}

const PREFIX_BITS = /^(0|[1-9][0-9]{0,2})$/

// parseCIDR은 s를 v6이면 IPv6, 아니면 IPv4 CIDR로 읽는다. masked면 주소가 네트워크 주소여야 한다(10.30.0.0/24).
export function parseCIDR(s: string, v6: boolean, masked = true): Prefix | null {
  const parts = s.split('/')
  if (parts.length !== 2 || !PREFIX_BITS.test(parts[1])) return null
  const width = v6 ? 128 : 32
  const bits = Number(parts[1])
  if (bits > width) return null
  const addr = v6 ? parseIPv6(parts[0]) : parseIPv4(parts[0])
  if (addr === null) return null
  const host = (1n << BigInt(width - bits)) - 1n
  if (masked && (addr & host) !== 0n) return null
  return { v6, addr: addr & ~host, bits }
}

// prefixContains는 addr가 p 안에 있는지다(같은 종류의 주소여야 한다).
export function prefixContains(p: Prefix, addr: bigint, v6: boolean): boolean {
  if (p.v6 !== v6) return false
  const shift = BigInt((v6 ? 128 : 32) - p.bits)
  return addr >> shift === p.addr >> shift
}

// 이름 형식. 백엔드의 networkNamePattern·networkInterfacePattern·networkAuxNamePattern과 같다.
const NETWORK_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/
const INTERFACE_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,14}$/
const AUX_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/

export function validNetworkName(s: string): boolean {
  return NETWORK_NAME.test(s)
}

export function validInterfaceName(s: string): boolean {
  return INTERFACE_NAME.test(s)
}

export type NetworkDriver = ComposeNetworkInput['driver']

export const NETWORK_DRIVERS: readonly NetworkDriver[] = ['bridge', 'macvlan', 'ipvlan']

// NETWORK_MODES는 드라이버마다 고를 수 있는 모드다(빈 값은 docker 기본값).
export const NETWORK_MODES: Readonly<Record<NetworkDriver, readonly string[]>> = {
  bridge: [],
  macvlan: ['bridge', 'private', 'vepa', 'passthru'],
  ipvlan: ['l2', 'l3'],
}

// MAX_AUX는 보조 주소 수의 상한이다(백엔드 maxNetworkAux).
export const MAX_AUX = 16

// NetworkForm은 새 네트워크 대화상자의 입력이다. 드라이버나 IPv6을 바꿔도 다른 칸의 값은 남기고, 보낼 때 쓰지 않는다.
export interface NetworkForm {
  name: string
  driver: NetworkDriver
  parent: string
  mode: string
  internal: boolean
  subnet: string
  gateway: string
  ipRange: string
  auxAddresses: string
  ipv6: boolean
  subnet6: string
  gateway6: string
}

export const EMPTY_NETWORK_FORM: NetworkForm = {
  name: '',
  driver: 'bridge',
  parent: '',
  mode: '',
  internal: false,
  subnet: '',
  gateway: '',
  ipRange: '',
  auxAddresses: '',
  ipv6: false,
  subnet6: '',
  gateway6: '',
}

export type NetworkField = 'name' | 'parent' | 'mode' | 'subnet' | 'gateway' | 'ipRange' | 'auxAddresses' | 'subnet6' | 'gateway6'

// NetworkFieldError는 칸의 오류다. required는 비어 있어 만들 수 없다는 뜻이며 화면에 문구를 보이지 않는다.
export type NetworkFieldError =
  | 'required'
  | 'name'
  | 'taken'
  | 'parent'
  | 'mode'
  | 'subnet'
  | 'subnet6'
  | 'ipv4'
  | 'ipv6'
  | 'cidr'
  | 'needsSubnet'
  | 'outside'
  | 'aux'
  | 'auxDuplicate'
  | 'auxMany'

export type NetworkFormErrors = Partial<Record<NetworkField, NetworkFieldError>>

const usesParent = (d: NetworkDriver) => d !== 'bridge'

// checkNetworkForm은 새 네트워크 입력을 백엔드(NetworkCreateParams)와 같은 규칙으로 검사한다. taken은 이미 있는 이름이다.
export function checkNetworkForm(form: NetworkForm, taken: (name: string) => boolean): NetworkFormErrors {
  const errors: NetworkFormErrors = {}
  const name = form.name.trim()
  if (name === '') errors.name = 'required'
  else if (!validNetworkName(name)) errors.name = 'name'
  else if (taken(name)) errors.name = 'taken'

  if (usesParent(form.driver)) {
    const parent = form.parent.trim()
    if (parent === '') errors.parent = 'required'
    else if (!validInterfaceName(parent)) errors.parent = 'parent'
    if (form.mode !== '' && !NETWORK_MODES[form.driver].includes(form.mode)) errors.mode = 'mode'
  }

  const subnetText = form.subnet.trim()
  const subnet = subnetText === '' ? null : parseCIDR(subnetText, false)
  if (subnetText !== '' && !subnet) errors.subnet = 'subnet'
  // 게이트웨이·IP 범위는 서브넷 안이어야 한다. 서브넷이 잘못됐으면 서브넷 칸의 오류만 보인다.
  const inSubnet = (field: 'gateway' | 'ipRange', check: (p: Prefix) => boolean) => {
    if (subnetText === '') errors[field] = 'needsSubnet'
    else if (subnet && !check(subnet)) errors[field] = 'outside'
  }
  const gateway = form.gateway.trim()
  if (gateway !== '') {
    const gw = parseIPv4(gateway)
    if (gw === null) errors.gateway = 'ipv4'
    else inSubnet('gateway', (p) => prefixContains(p, gw, false))
  }
  const ipRange = form.ipRange.trim()
  if (ipRange !== '') {
    const r = parseCIDR(ipRange, false)
    if (!r) errors.ipRange = 'cidr'
    else inSubnet('ipRange', (p) => r.bits >= p.bits && prefixContains(p, r.addr, false))
  }

  let subnet6: Prefix | null = null
  if (form.ipv6) {
    const subnet6Text = form.subnet6.trim()
    subnet6 = subnet6Text === '' ? null : parseCIDR(subnet6Text, true)
    if (subnet6Text !== '' && !subnet6) errors.subnet6 = 'subnet6'
    const gateway6 = form.gateway6.trim()
    if (gateway6 !== '') {
      const gw = parseIPv6(gateway6)
      if (gw === null) errors.gateway6 = 'ipv6'
      else if (subnet6Text === '') errors.gateway6 = 'needsSubnet'
      else if (subnet6 && !prefixContains(subnet6, gw, true)) errors.gateway6 = 'outside'
    }
  }

  const aux = checkAux(form.auxAddresses, subnet, subnet6)
  if (aux) errors.auxAddresses = aux
  return errors
}

// checkAux는 보조 주소("이름=IP"를 쉼표로 이은 값)를 검사한다. 빈 항목은 버린다.
function checkAux(text: string, subnet: Prefix | null, subnet6: Prefix | null): NetworkFieldError | null {
  const names = new Set<string>()
  let count = 0
  for (const raw of text.split(',')) {
    const entry = raw.trim()
    if (entry === '') continue
    const eq = entry.indexOf('=')
    if (eq < 0) return 'aux'
    const name = entry.slice(0, eq).trim()
    const ip = entry.slice(eq + 1).trim()
    if (!AUX_NAME.test(name)) return 'aux'
    if (names.has(name)) return 'auxDuplicate'
    names.add(name)
    const v4 = parseIPv4(ip)
    const v6 = v4 === null ? parseIPv6(ip) : null
    if (v4 === null && v6 === null) return 'aux'
    const p = v4 !== null ? subnet : subnet6
    if (!p) return 'needsSubnet'
    if (!prefixContains(p, v4 ?? v6 ?? 0n, v4 === null)) return 'outside'
    count++
  }
  return count > MAX_AUX ? 'auxMany' : null
}

// networkInput은 보낼 입력이다. 쓰지 않는 칸(bridge의 상위 인터페이스, 꺼진 IPv6)은 비운다. 백엔드가 다시 검사한다.
export function networkInput(form: NetworkForm): ComposeNetworkInput {
  const parent = usesParent(form.driver)
  return {
    driver: form.driver,
    parent: parent ? form.parent.trim() : '',
    mode: parent ? form.mode : '',
    internal: !parent && form.internal,
    subnet: form.subnet.trim(),
    gateway: form.gateway.trim(),
    ipRange: form.ipRange.trim(),
    auxAddresses: form.auxAddresses
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s !== '')
      .join(','),
    ipv6: form.ipv6,
    subnet6: form.ipv6 ? form.subnet6.trim() : '',
    gateway6: form.ipv6 ? form.gateway6.trim() : '',
  }
}

export type ConnectIPError = 'ipv4' | 'outside'

// checkConnectIP는 연결할 때의 고정 IP다. 비우면 docker가 고른다. IPv4이고 네트워크의 서브넷 안이어야 한다.
export function checkConnectIP(ip: string, subnets: readonly string[]): ConnectIPError | null {
  const s = ip.trim()
  if (s === '') return null
  const v = parseIPv4(s)
  if (v === null) return 'ipv4'
  return subnets.some((x) => {
    const p = parseCIDR(x, false, false)
    return p !== null && prefixContains(p, v, false)
  })
    ? null
    : 'outside'
}

// ipv4Subnets는 네트워크의 IPv4 서브넷이다(고정 IP를 줄 수 있는지).
export function ipv4Subnets(nw: Pick<ComposeNetwork, 'subnets'>): string[] {
  return nw.subnets.filter((s) => parseCIDR(s, false, false) !== null)
}

// networkErrorKey는 네트워크 조작이 실패한 이유의 문구다.
export function networkErrorKey(err: unknown): ParseKeys {
  if (!(err instanceof ApiError) || !err.code) return 'actions.error.unknown'
  switch (err.code) {
    case 'job_busy':
      return 'containerManager.error.busy'
    case 'compose_rejected':
      // 409는 백엔드가 연결된 컨테이너를 보고 삭제를 막은 것이고, 422는 docker가 거절한 것이다(출력은 detail).
      return err.status === 409 ? 'containerManager.networks.failure.inUse' : 'containerManager.networks.failure.rejected'
    case 'compose_name_taken':
      return 'containerManager.networks.errors.taken'
    case 'bad_request':
      return 'containerManager.networks.failure.changed'
    default:
      return actionErrorKey(err.code)
  }
}
