// Tailscale 애드온 응답 검사와 표시 계산. DOM에 의존하지 않아 node 환경에서 테스트한다.
import { hasAddonSources } from '../../api/client'
import { isArrayOf, isBool, isNum, isObj, isOneOf, isOptional, isStr } from '../../api/guards'
import type {
  TailscaleConnectResult,
  TailscaleData,
  TailscaleDevice,
  TailscaleDNS,
  TailscaleHost,
  TailscaleLock,
  TailscalePingReply,
  TailscalePingResult,
  TailscalePrefs,
  TailscaleServe,
  TailscaleTailnet,
} from '../../api/types.gen'

const isStrList = (v: unknown): v is string[] => isArrayOf(v, isStr)
const optStr = (v: unknown) => isOptional(v, isStr)
const optBool = (v: unknown) => isOptional(v, isBool)
const optStrList = (v: unknown) => isOptional(v, isStrList)

function isDevice(v: unknown): v is TailscaleDevice {
  return (
    isObj(v) &&
    isStr(v.id) &&
    isStr(v.name) &&
    isStr(v.hostName) &&
    isStr(v.dnsName) &&
    isStr(v.os) &&
    isStrList(v.addresses) &&
    isBool(v.online) &&
    isOneOf(v.connection, ['direct', 'relay', 'peer-relay', 'idle', ''] as const) &&
    isNum(v.rxBytes) &&
    isNum(v.txBytes) &&
    optStr(v.relay) &&
    optStr(v.lastSeen) &&
    optStr(v.keyExpiry) &&
    optBool(v.expired) &&
    optBool(v.exitNode) &&
    optBool(v.exitNodeOption) &&
    optStrList(v.routes) &&
    optStrList(v.tags) &&
    optStr(v.owner)
  )
}

function isTailnet(v: unknown): v is TailscaleTailnet {
  return isObj(v) && isStr(v.name) && isStr(v.magicDnsSuffix) && isBool(v.magicDnsEnabled) && isBool(v.adminConsole)
}

function isPrefs(v: unknown): v is TailscalePrefs {
  if (!isObj(v)) return false
  const bools = [
    'acceptDns',
    'acceptRoutes',
    'shieldsUp',
    'advertiseExitNode',
    'exitNodeAllowLanAccess',
    'ssh',
    'autoUpdate',
    'updateCheck',
    'webClient',
    'snatSubnetRoutes',
    'statefulFiltering',
  ]
  return (
    isStr(v.hostname) &&
    isStrList(v.advertiseRoutes) &&
    isStr(v.exitNode) &&
    isStr(v.netfilterMode) &&
    isStr(v.operator) &&
    bools.every((k) => isBool(v[k]))
  )
}

function isDNS(v: unknown): v is TailscaleDNS {
  return (
    isObj(v) &&
    isBool(v.magicDns) &&
    isStrList(v.resolvers) &&
    isArrayOf(v.splitDns, (s): s is TailscaleDNS['splitDns'][number] => isObj(s) && isStr(s.domain) && isStrList(s.resolvers)) &&
    isStrList(v.searchDomains) &&
    isStrList(v.systemNameservers)
  )
}

function isServe(v: unknown): v is TailscaleServe {
  return (
    isObj(v) &&
    isArrayOf(
      v.entries,
      (e): e is TailscaleServe['entries'][number] =>
        isObj(e) &&
        isNum(e.port) &&
        isOneOf(e.protocol, ['https', 'http', 'tcp', 'tls-terminated-tcp'] as const) &&
        isBool(e.funnel),
    )
  )
}

function isLock(v: unknown): v is TailscaleLock {
  return isObj(v) && isBool(v.enabled)
}

function isHost(v: unknown): v is TailscaleHost {
  return (
    isObj(v) &&
    optBool(v.ipv4Forwarding) &&
    optBool(v.ipv6Forwarding) &&
    isArrayOf(v.lan, (l): l is TailscaleHost['lan'][number] => isObj(l) && isStr(l.interface) && isStr(l.subnet))
  )
}

// isTailscaleData는 현황 응답을 검사한다. tailscaled가 멈췄거나(daemon: stopped) 로그인하지 않았으면 self·tailnet이
// 없거나 비어 있고, 위젯 응답(detail 없음)에는 prefs 이하가 없다. 이런 모양도 모두 받아야 한다.
export function isTailscaleData(v: unknown): v is TailscaleData {
  return (
    isObj(v) &&
    hasAddonSources(v) &&
    isOneOf(v.daemon, ['running', 'stopped'] as const) &&
    isStr(v.backendState) &&
    isStr(v.version) &&
    optStr(v.latestVersion) &&
    isBool(v.viaTailnet) &&
    isOptional(v.self, isDevice) &&
    isBool(v.exitNodeApproved) &&
    isOptional(v.tailnet, isTailnet) &&
    isArrayOf(v.peers, isDevice) &&
    isStrList(v.health) &&
    isOptional(v.prefs, isPrefs) &&
    isOptional(v.dns, isDNS) &&
    isOptional(v.serve, isServe) &&
    isOptional(v.lock, isLock) &&
    isOptional(v.host, isHost)
  )
}

export function isPingResult(v: unknown): v is TailscalePingResult {
  return (
    isObj(v) &&
    isNum(v.timedOut) &&
    isArrayOf(
      v.replies,
      (r): r is TailscalePingReply =>
        isObj(r) && isOneOf(r.path, ['direct', 'derp', 'peer-relay'] as const) && isStr(r.via) && isNum(r.latencyMs),
    )
  )
}

// isConnectResult는 연결 조작의 응답이다. 로그인 주소는 링크와 QR로 그리므로 https 주소만 받는다(백엔드도 거른다).
export function isConnectResult(v: unknown): v is TailscaleConnectResult {
  return (
    isObj(v) &&
    isStr(v.backendState) &&
    isOptional(v.authUrl, (u): u is string => isStr(u) && (u === '' || /^https:\/\/[^/@\s]+(\/\S*)?$/.test(u)))
  )
}

// TailscaleState는 화면이 보이는 연결 상태다(tailscale.state.*).
//   - daemonDown: tailscaled에 닿지 못했다
//   - needsLogin: 로그인하지 않았거나 키가 만료되었다(NeedsLogin, NoState)
//   - needsApproval: 관리 콘솔에서 기기 승인을 기다린다(NeedsMachineAuth)
//   - stopped: 로그인했지만 연결을 끊었다(tailscale down)
//   - starting: 연결하는 중이거나 모르는 상태다
//   - connected: 연결됨(Running)
export type TailscaleState = 'daemonDown' | 'needsLogin' | 'needsApproval' | 'stopped' | 'starting' | 'connected'

export function tailscaleState(d: TailscaleData): TailscaleState {
  if (d.daemon === 'stopped') return 'daemonDown'
  switch (d.backendState) {
    case 'Running':
      return 'connected'
    case 'NeedsLogin':
    case 'NoState':
      return 'needsLogin'
    case 'NeedsMachineAuth':
      return 'needsApproval'
    case 'Stopped':
      return 'stopped'
    default:
      return 'starting'
  }
}

// Tone은 상태 점의 색이다.
export type Tone = 'ok' | 'warn' | 'crit' | 'idle'

// stateTone은 연결 상태의 색이다. 연결되었어도 건강 경고가 있으면 warn이다.
export function stateTone(state: TailscaleState, health: readonly string[]): Tone {
  switch (state) {
    case 'connected':
      return health.length > 0 ? 'warn' : 'ok'
    case 'needsLogin':
    case 'needsApproval':
      return 'warn'
    case 'daemonDown':
      return 'crit'
    default:
      return 'idle'
  }
}

// ipv4·ipv6는 기기 주소 중 첫 IPv4·IPv6다.
export function ipv4(d: TailscaleDevice): string | undefined {
  return d.addresses.find((a) => !a.includes(':'))
}

export function ipv6(d: TailscaleDevice): string | undefined {
  return d.addresses.find((a) => a.includes(':'))
}

// DeviceRow는 기기 표의 한 줄이다. self는 이 NAS다.
export interface DeviceRow {
  device: TailscaleDevice
  self: boolean
}

// deviceRows는 기기 표의 줄이다. 테일넷에 로그인했으면 이 NAS를 맨 앞에 두고(연결되어 있을 때만 온라인), 나머지는
// 온라인 기기 먼저 이름순이다.
export function deviceRows(d: TailscaleData, locale: string): DeviceRow[] {
  const collator = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' })
  const peers = [...d.peers].sort((a, b) => Number(b.online) - Number(a.online) || collator.compare(a.name, b.name))
  const rows = peers.map((device) => ({ device, self: false }))
  if (d.tailnet && d.self) {
    rows.unshift({ device: { ...d.self, online: tailscaleState(d) === 'connected' }, self: true })
  }
  return rows
}

export interface DeviceCounts {
  total: number
  online: number
  direct: number
  relay: number
}

// countDevices는 기기 수다. 연결 경로는 이 NAS를 빼고 센다.
export function countDevices(rows: readonly DeviceRow[]): DeviceCounts {
  const c = { total: rows.length, online: 0, direct: 0, relay: 0 }
  for (const r of rows) {
    if (r.device.online) c.online++
    if (r.self) continue
    if (r.device.connection === 'direct') c.direct++
    else if (r.device.connection === 'relay' || r.device.connection === 'peer-relay') c.relay++
  }
  return c
}

export type DeviceFilter = 'all' | 'online' | 'exit'

// filterDevices는 거르기와 찾기를 적용한다. 찾기는 이름, MagicDNS 이름, 주소, OS, 소유자, 태그에서 대소문자를 가리지
// 않고 찾는다.
export function filterDevices(rows: readonly DeviceRow[], filter: DeviceFilter, query: string): DeviceRow[] {
  const q = query.trim().toLowerCase()
  return rows.filter(({ device: d }) => {
    if (filter === 'online' && !d.online) return false
    if (filter === 'exit' && !d.exitNodeOption && !d.exitNode) return false
    if (!q) return true
    return [d.name, d.dnsName, d.os, d.owner ?? '', ...d.addresses, ...(d.tags ?? [])].some((s) =>
      s.toLowerCase().includes(q),
    )
  })
}

// exitNodeInUse는 지금 쓰는 출구 노드다.
export function exitNodeInUse(d: TailscaleData): TailscaleDevice | undefined {
  return d.peers.find((p) => p.exitNode)
}

// RouteStatus는 이 NAS가 공유하는 서브넷 경로 하나와 관리 콘솔 승인 여부다.
export interface RouteStatus {
  route: string
  approved: boolean
}

// advertisedRoutes는 이 NAS가 광고하는 서브넷 경로와 승인 여부다(설정이 없으면 빈 목록). 승인된 경로는 self.routes에
// 있다.
export function advertisedRoutes(d: TailscaleData): RouteStatus[] {
  const approved = new Set(d.self?.routes ?? [])
  return (d.prefs?.advertiseRoutes ?? []).map((route) => ({ route, approved: approved.has(route) }))
}

// forwardingOff는 서브넷 경로나 출구 노드를 광고하는데 IP 포워딩이 꺼져 있는지다. IPv6 경로가 있으면 IPv6 포워딩도
// 본다. 읽지 못한 값은 꺼져 있다고 보지 않는다.
export function forwardingOff(d: TailscaleData): boolean {
  const p = d.prefs
  const h = d.host
  if (!p || !h) return false
  const routes = p.advertiseRoutes
  const v4 = p.advertiseExitNode || routes.some((r) => !r.includes(':'))
  const v6 = p.advertiseExitNode || routes.some((r) => r.includes(':'))
  return (v4 && h.ipv4Forwarding === false) || (v6 && h.ipv6Forwarding === false)
}

const DAY_MS = 86_400_000

// daysUntil은 at까지 남은 날 수(내림)다. 지났으면 0 이하, 읽을 수 없으면 null이다.
export function daysUntil(at: string | undefined, now: number): number | null {
  if (!at) return null
  const t = Date.parse(at)
  if (Number.isNaN(t)) return null
  return Math.floor((t - now) / DAY_MS)
}

// KEY_EXPIRY_WARN_DAYS는 키 만료를 경고할 남은 날 수다.
export const KEY_EXPIRY_WARN_DAYS = 14

// lastSeenText는 오프라인 기기가 마지막으로 보인 때를 "3분 전", "2시간 전", "어제", "45일 전"처럼 보인다.
export function lastSeenText(at: string, now: number, locale: string): string | null {
  const t = Date.parse(at)
  if (Number.isNaN(t)) return null
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
  const minutes = Math.floor(Math.max(0, now - t) / 60_000)
  if (minutes < 60) return rtf.format(-minutes, 'minute')
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return rtf.format(-hours, 'hour')
  return rtf.format(-Math.floor(hours / 24), 'day')
}

// pingTargets는 핑을 보낼 수 있는 기기다(온라인이고 Tailscale 주소가 있는 다른 기기). 주소는 IPv4를 먼저 쓴다.
export function pingTargets(d: TailscaleData): { device: TailscaleDevice; address: string }[] {
  const out: { device: TailscaleDevice; address: string }[] = []
  for (const p of d.peers) {
    const address = ipv4(p) ?? ipv6(p)
    if (p.online && address) out.push({ device: p, address })
  }
  return out
}

// PingOutcome은 핑 결과의 요약이다(tailscale.diag.result.*).
export type PingOutcome = 'direct' | 'relay' | 'none'

export function pingOutcome(r: TailscalePingResult): PingOutcome {
  if (r.replies.some((x) => x.path === 'direct')) return 'direct'
  return r.replies.length > 0 ? 'relay' : 'none'
}

// ADMIN_CONSOLE_URL은 Tailscale 관리 콘솔의 기기 목록이다(tailnet.adminConsole일 때만 보인다).
export const ADMIN_CONSOLE_URL = 'https://login.tailscale.com/admin/machines'

// DAEMON_START_COMMAND는 tailscaled가 멈췄을 때 사용자가 SSH에서 실행할 명령이다.
export const DAEMON_START_COMMAND = 'sudo systemctl enable --now tailscaled'

// FORWARDING_COMMAND는 IP 포워딩을 켜고 다시 시작한 뒤에도 유지하는 명령이다(Tailscale 문서와 같은 값). OMV는 자기
// 이름의 sysctl 파일만 관리하므로 따로 둔 파일을 덮어쓰지 않는다.
export const FORWARDING_COMMAND =
  "printf 'net.ipv4.ip_forward = 1\\nnet.ipv6.conf.all.forwarding = 1\\n' | sudo tee /etc/sysctl.d/99-tailscale.conf && sudo sysctl -p /etc/sysctl.d/99-tailscale.conf"
