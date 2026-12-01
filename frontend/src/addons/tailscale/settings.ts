// Tailscale 설정 바꾸기의 계산: 바꾸려는 값(초안)과 지금 설정의 차이, 적용 전 경고, 서브넷 경로·기기 이름 검사, LAN
// 겹침. DOM에 의존하지 않아 node 환경에서 테스트한다.
//
// 초안은 창이 가진다(경로 페이지와 설정 페이지가 함께 쓰는 적용 막대). 키마다 원하는 값을 두고, 적용할 때 지금
// 설정(prefs)과 다른 키만 보낸다(백엔드는 빈 입력과 모르는 키를 거절한다).
import type { TailscaleData, TailscalePrefs, TailscaleSettings } from '../../api/types.gen'

export type Draft = TailscaleSettings
export type SettingKey = keyof TailscaleSettings

// SETTING_KEYS는 적용 확인에 보이는 순서다.
export const SETTING_KEYS: readonly SettingKey[] = [
  'hostname',
  'acceptDns',
  'acceptRoutes',
  'shieldsUp',
  'advertiseRoutes',
  'advertiseExitNode',
  'exitNode',
  'exitNodeAllowLanAccess',
  'ssh',
  'autoUpdate',
  'updateCheck',
  'webClient',
  'snatSubnetRoutes',
  'statefulFiltering',
]

function sameRoutes(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  const set = new Set(a)
  return b.every((r) => set.has(r))
}

// settingsDiff는 초안 중 지금 설정과 다른 값만 담은 적용 입력이다.
export function settingsDiff(prefs: TailscalePrefs, draft: Draft): TailscaleSettings {
  const out: Record<string, unknown> = {}
  for (const key of SETTING_KEYS) {
    const want = draft[key]
    if (want === undefined) continue
    const have = prefs[key]
    const same = Array.isArray(want) && Array.isArray(have) ? sameRoutes(want, have) : want === have
    if (!same) out[key] = want
  }
  return out as TailscaleSettings
}

// effective는 초안에 있으면 초안 값, 없으면 지금 설정 값이다.
export function effective<K extends SettingKey>(prefs: TailscalePrefs, draft: Draft, key: K): TailscalePrefs[K] {
  return (draft[key] ?? prefs[key]) as TailscalePrefs[K]
}

// changedKeys는 지금 설정과 다른 키다(화면의 바뀐 표시).
export function changedKeys(prefs: TailscalePrefs, draft: Draft): Set<SettingKey> {
  return new Set(Object.keys(settingsDiff(prefs, draft)) as SettingKey[])
}

// --- 주소 계산

interface Prefix {
  v6: boolean
  // 주소의 정수 값과 접두사 길이
  addr: bigint
  bits: number
}

function parseIPv4(s: string): bigint | null {
  const parts = s.split('.')
  if (parts.length !== 4) return null
  let v = 0n
  for (const p of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(p)) return null
    const n = Number(p)
    if (n > 255) return null
    v = (v << 8n) | BigInt(n)
  }
  return v
}

function parseIPv6(s: string): bigint | null {
  if (s.includes('%') || s.includes('.')) return null
  const halves = s.split('::')
  if (halves.length > 2) return null
  const groups = (h: string) => (h === '' ? [] : h.split(':'))
  const head = groups(halves[0])
  const tail = halves.length === 2 ? groups(halves[1]) : []
  const fill = 8 - head.length - tail.length
  if (halves.length === 2 ? fill < 1 : head.length !== 8) return null
  let v = 0n
  for (const g of [...head, ...Array<string>(halves.length === 2 ? fill : 0).fill('0'), ...tail]) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null
    v = (v << 16n) | BigInt(parseInt(g, 16))
  }
  return v
}

// parsePrefix는 CIDR(주소/길이)을 읽는다. 읽을 수 없으면 null이다.
export function parsePrefix(s: string): Prefix | null {
  const m = /^([^/\s]+)\/(\d{1,3})$/.exec(s.trim())
  if (!m) return null
  const bits = Number(m[2])
  const v4 = parseIPv4(m[1])
  if (v4 !== null) return bits <= 32 ? { v6: false, addr: v4, bits } : null
  const v6 = parseIPv6(m[1])
  if (v6 !== null) return bits <= 128 ? { v6: true, addr: v6, bits } : null
  return null
}

const width = (p: Prefix) => (p.v6 ? 128n : 32n)

function hostBitsZero(p: Prefix): boolean {
  const host = width(p) - BigInt(p.bits)
  return (p.addr & ((1n << host) - 1n)) === 0n
}

// overlaps는 두 접두사가 같은 주소를 하나라도 담는지다(주소 계열이 다르면 false).
export function overlaps(a: Prefix, b: Prefix): boolean {
  if (a.v6 !== b.v6) return false
  const bits = BigInt(Math.min(a.bits, b.bits))
  const shift = width(a) - bits
  return a.addr >> shift === b.addr >> shift
}

const TAILSCALE_V4 = parsePrefix('100.64.0.0/10')!
const TAILSCALE_V6 = parsePrefix('fd7a:115c:a1e0::/48')!

// RouteError는 서브넷 경로 입력이 받아들여지지 않는 이유다(tailscale.routes.error.*).
//   - format: CIDR이 아니다
//   - hostBits: 네트워크 주소가 아니다(호스트 비트가 있다)
//   - default: 기본 경로다(출구 노드 제공으로 한다)
//   - tailscale: Tailscale 주소 범위와 겹친다
//   - duplicate: 이미 목록에 있다
//   - tooMany: 64개를 넘는다
export type RouteError = 'format' | 'hostBits' | 'default' | 'tailscale' | 'duplicate' | 'tooMany'

// MAX_ROUTES는 백엔드(proto.MaxTailscaleRoutes)와 같다.
export const MAX_ROUTES = 64

// checkRoute는 추가할 서브넷 경로를 백엔드(proto.ValidTailscaleRoute)와 같은 기준으로 검사한다. 통과하면 백엔드가
// 받는 정규형(소문자, 앞뒤 공백 없음)을 돌려준다.
export function checkRoute(input: string, current: readonly string[]): { route: string } | { error: RouteError } {
  const s = input.trim().toLowerCase()
  const p = parsePrefix(s)
  if (!p) return { error: 'format' }
  if (p.bits === 0) return { error: 'default' }
  if (!hostBitsZero(p)) return { error: 'hostBits' }
  if (overlaps(p, TAILSCALE_V4) || overlaps(p, TAILSCALE_V6)) return { error: 'tailscale' }
  const route = canonical(p)
  if (current.includes(route)) return { error: 'duplicate' }
  if (current.length >= MAX_ROUTES) return { error: 'tooMany' }
  return { route }
}

// canonical은 Go netip.Prefix.String()과 같은 꼴이다(IPv6은 가장 긴 0 묶음을 ::로 줄인다).
function canonical(p: Prefix): string {
  if (!p.v6) {
    const o = [24n, 16n, 8n, 0n].map((s) => String((p.addr >> s) & 255n))
    return `${o.join('.')}/${p.bits}`
  }
  const g = Array.from({ length: 8 }, (_, i) => Number((p.addr >> BigInt((7 - i) * 16)) & 0xffffn))
  // 가장 긴 0 묶음(2개 이상)을 찾는다.
  let best = -1
  let bestLen = 1
  for (let i = 0; i < 8; ) {
    if (g[i] !== 0) {
      i++
      continue
    }
    let j = i
    while (j < 8 && g[j] === 0) j++
    if (j - i > bestLen) {
      best = i
      bestLen = j - i
    }
    i = j
  }
  const hex = (xs: number[]) => xs.map((x) => x.toString(16)).join(':')
  const text = best < 0 ? hex(g) : `${hex(g.slice(0, best))}::${hex(g.slice(best + bestLen))}`
  return `${text}/${p.bits}`
}

// HOSTNAME은 백엔드(proto.ValidTailscaleHostname)와 같다. 빈 문자열은 OS 호스트 이름을 쓴다는 뜻이다.
const HOSTNAME = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/

export function validHostname(s: string): boolean {
  return s === '' || HOSTNAME.test(s)
}

// LanOverlap은 다른 기기가 공유하는 서브넷 경로가 이 NAS의 LAN과 겹치는 경우다.
export interface LanOverlap {
  device: string
  route: string
  subnet: string
}

// lanOverlaps는 다른 기기의 승인된 서브넷 경로 중 이 NAS가 직접 붙은 서브넷과 겹치는 것이다. 다른 기기의 서브넷
// 경로를 받으면 이 서브넷으로 가는 통신이 그 기기로 가 LAN이 끊길 수 있다.
export function lanOverlaps(d: TailscaleData): LanOverlap[] {
  const lan = (d.host?.lan ?? []).flatMap((l) => {
    const p = parsePrefix(l.subnet)
    return p ? [{ subnet: l.subnet, p }] : []
  })
  const out: LanOverlap[] = []
  for (const peer of d.peers) {
    for (const route of peer.routes ?? []) {
      const r = parsePrefix(route)
      if (!r || r.bits === 0) continue
      const hit = lan.find((l) => overlaps(l.p, r))
      if (hit) out.push({ device: peer.name, route, subnet: hit.subnet })
    }
  }
  return out
}

// suggestedRoutes는 서브넷 공유에 제안할 이 NAS의 LAN 서브넷이다(이미 목록에 있는 것은 뺀다).
export function suggestedRoutes(d: TailscaleData, current: readonly string[]): { subnet: string; iface: string }[] {
  const seen = new Set(current)
  const out: { subnet: string; iface: string }[] = []
  for (const l of d.host?.lan ?? []) {
    const c = checkRoute(l.subnet, current)
    if ('route' in c && !seen.has(c.route)) {
      seen.add(c.route)
      out.push({ subnet: c.route, iface: l.interface })
    }
  }
  return out
}

// SettingWarning은 적용 확인에 보이는 경고다(tailscale.apply.warn.*). 켜거나 새로 고르는 쪽만 경고한다.
//   - lanOverlap: 받을 서브넷 경로가 이 NAS의 LAN과 겹친다
//   - shieldsUpRemote: 들어오는 연결을 막는데 지금 Tailscale 주소로 접속해 있다
//   - ssh: Tailscale SSH는 OMV의 SSH 설정을 거치지 않는다
//   - exitNode: 이 NAS의 인터넷 통신이 그 기기를 거친다
//   - exitNodeNoLan: 출구 노드를 쓰면서 LAN 접근을 끄면 LAN에서 이 NAS에 닿지 못한다
//   - forwarding: 광고에 필요한 IP 포워딩이 꺼져 있다
//   - autoUpdate: Tailscale이 스스로 패키지를 업데이트한다
//   - acceptDns: 이 NAS의 DNS 설정을 Tailscale이 바꾼다
export type SettingWarning = { key: SettingKey } & (
  | { kind: 'lanOverlap'; overlap: LanOverlap }
  | { kind: 'shieldsUpRemote' }
  | { kind: 'ssh' }
  | { kind: 'exitNode'; name: string }
  | { kind: 'exitNodeNoLan' }
  | { kind: 'forwarding' }
  | { kind: 'autoUpdate' }
  | { kind: 'acceptDns' }
)

// settingsWarnings는 적용 입력(diff) 전체의 경고다(SETTING_KEYS 순서). key는 경고가 딸린 바뀐 설정이다.
export function settingsWarnings(prefs: TailscalePrefs, diff: TailscaleSettings, d: TailscaleData): SettingWarning[] {
  const out: SettingWarning[] = []
  if (diff.acceptDns) out.push({ key: 'acceptDns', kind: 'acceptDns' })
  if (diff.acceptRoutes) for (const overlap of lanOverlaps(d)) out.push({ key: 'acceptRoutes', kind: 'lanOverlap', overlap })
  if (diff.shieldsUp && d.viaTailnet) out.push({ key: 'shieldsUp', kind: 'shieldsUpRemote' })
  const advertising =
    diff.advertiseExitNode === true || (diff.advertiseRoutes !== undefined && diff.advertiseRoutes.length > 0)
  if (advertising && forwardingOffFor(d, prefs, diff)) {
    out.push({ key: diff.advertiseExitNode ? 'advertiseExitNode' : 'advertiseRoutes', kind: 'forwarding' })
  }
  if (diff.exitNode) {
    const peer = d.peers.find((p) => p.addresses.includes(diff.exitNode!))
    out.push({ key: 'exitNode', kind: 'exitNode', name: peer?.name ?? diff.exitNode })
  }
  const exitNode = diff.exitNode ?? prefs.exitNode
  const allowLan = diff.exitNodeAllowLanAccess ?? prefs.exitNodeAllowLanAccess
  if (exitNode !== '' && !allowLan && (diff.exitNode !== undefined || diff.exitNodeAllowLanAccess !== undefined)) {
    out.push({ key: diff.exitNode !== undefined ? 'exitNode' : 'exitNodeAllowLanAccess', kind: 'exitNodeNoLan' })
  }
  if (diff.ssh) out.push({ key: 'ssh', kind: 'ssh' })
  if (diff.autoUpdate) out.push({ key: 'autoUpdate', kind: 'autoUpdate' })
  return out
}

// exitConflict는 초안대로면 출구 노드를 쓰면서 출구 노드로 광고하게 되는지다(CLI가 거절한다).
export function exitConflict(prefs: TailscalePrefs, draft: Draft): boolean {
  return effective(prefs, draft, 'exitNode') !== '' && effective(prefs, draft, 'advertiseExitNode')
}

// forwardingOffFor는 적용한 뒤의 광고에 필요한 IP 포워딩이 꺼져 있는지다(읽지 못한 값은 꺼져 있다고 보지 않는다).
function forwardingOffFor(d: TailscaleData, prefs: TailscalePrefs, diff: TailscaleSettings): boolean {
  const h = d.host
  if (!h) return false
  const routes = diff.advertiseRoutes ?? prefs.advertiseRoutes
  const exit = diff.advertiseExitNode ?? prefs.advertiseExitNode
  const v4 = exit || routes.some((r) => !r.includes(':'))
  const v6 = exit || routes.some((r) => r.includes(':'))
  return (v4 && h.ipv4Forwarding === false) || (v6 && h.ipv6Forwarding === false)
}

// pickExitNode는 출구 노드를 고를 때의 초안이다. 출구 노드를 쓰기 시작하면 LAN 접근을 기본으로 켠다(NAS가 LAN에서
// 끊기지 않게). 이미 쓰던 중이거나 초안에서 LAN 접근을 정했으면 그대로 두고, 쓰지 않기로 하면 LAN 접근 초안을 버린다.
export function pickExitNode(prefs: TailscalePrefs, draft: Draft, address: string): Draft {
  const next: Draft = { ...draft, exitNode: address }
  if (address === '') {
    delete next.exitNodeAllowLanAccess
  } else if (prefs.exitNode === '' && draft.exitNodeAllowLanAccess === undefined) {
    next.exitNodeAllowLanAccess = true
  }
  return next
}
