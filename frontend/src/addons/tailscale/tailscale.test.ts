import { describe, expect, it } from 'vitest'
import type { TailscaleData, TailscaleDevice } from '../../api/types.gen'
import {
  advertisedRoutes,
  countDevices,
  daysUntil,
  deviceRows,
  exitNodeInUse,
  filterDevices,
  forwardingOff,
  isConnectResult,
  isPingResult,
  isTailscaleData,
  lastSeenText,
  pingOutcome,
  pingTargets,
  stateTone,
  tailscaleState,
} from './tailscale'

// 값은 개발 서버의 가짜 CLI(cmd/faketailscale)와 같은 합성 테일넷이다.
function device(name: string, over: Partial<TailscaleDevice> = {}): TailscaleDevice {
  return {
    id: `id-${name}`,
    name,
    hostName: name,
    dnsName: `${name}.tailnet-demo.ts.net`,
    os: 'linux',
    addresses: ['100.101.102.110', 'fd7a:115c:a1e0::6e01'],
    online: true,
    connection: 'direct',
    rxBytes: 0,
    txBytes: 0,
    ...over,
  }
}

const self = device('maru-nas', {
  addresses: ['100.101.102.103', 'fd7a:115c:a1e0::6501'],
  online: false,
  connection: '',
  routes: ['192.168.10.0/24'],
  owner: 'demo@example.com',
})

function running(over: Partial<TailscaleData> = {}): TailscaleData {
  return {
    sources: ['tailscale-cli'],
    daemon: 'running',
    backendState: 'Running',
    version: '1.104.7',
    viaTailnet: false,
    self,
    exitNodeApproved: false,
    tailnet: { name: 'demo@example.com', magicDnsSuffix: 'tailnet-demo.ts.net', magicDnsEnabled: true, adminConsole: true },
    peers: [
      device('phone', { addresses: ['100.101.102.111'], connection: 'relay', relay: 'tok' }),
      device('office-pc', { addresses: ['100.101.102.140'], online: false, connection: '', lastSeen: '2026-11-30T09:00:00Z' }),
      device('vps-exit', { addresses: ['100.101.102.120'], exitNodeOption: true }),
      device('laptop', { owner: 'demo@example.com', os: 'macOS' }),
      device('backup-box', { addresses: ['100.101.102.150'], tags: ['tag:backup'], connection: 'idle' }),
    ],
    health: [],
    ...over,
  }
}

describe('isTailscaleData', () => {
  it('accepts every state the backend sends', () => {
    expect(isTailscaleData(running())).toBe(true)
    // 창(detail=1)
    expect(
      isTailscaleData(
        running({
          latestVersion: '1.106.2',
          prefs: {
            hostname: '',
            acceptDns: true,
            acceptRoutes: false,
            shieldsUp: false,
            advertiseRoutes: ['192.168.10.0/24'],
            advertiseExitNode: false,
            exitNode: '',
            exitNodeAllowLanAccess: false,
            ssh: false,
            autoUpdate: true,
            updateCheck: true,
            webClient: false,
            snatSubnetRoutes: true,
            statefulFiltering: false,
            netfilterMode: 'on',
            operator: '',
          },
          dns: { magicDns: true, resolvers: [], splitDns: [{ domain: 'corp.example', resolvers: ['10.0.0.53'] }], searchDomains: [], systemNameservers: [] },
          serve: { entries: [{ port: 443, protocol: 'https', funnel: true }] },
          lock: { enabled: false },
          host: { ipv4Forwarding: false, lan: [{ interface: 'enp3s0', subnet: '192.168.10.0/24' }] },
          failedSources: ['tailscale-cli'],
        }),
      ),
    ).toBe(true)
    // 로그인하지 않음: self는 이름뿐이고 tailnet이 없다
    expect(
      isTailscaleData({
        ...running({ backendState: 'NeedsLogin', peers: [] }),
        tailnet: undefined,
        self: { ...device('maru-nas'), id: '', dnsName: '', addresses: [], online: false, connection: '' },
      }),
    ).toBe(true)
    // tailscaled 멈춤
    expect(
      isTailscaleData({
        sources: ['tailscale-cli'],
        daemon: 'stopped',
        backendState: '',
        version: '',
        viaTailnet: false,
        exitNodeApproved: false,
        peers: [],
        health: [],
      }),
    ).toBe(true)
  })

  it('rejects other shapes', () => {
    expect(isTailscaleData(null)).toBe(false)
    expect(isTailscaleData('<html>')).toBe(false)
    expect(isTailscaleData({ ...running(), daemon: 'gone' })).toBe(false)
    expect(isTailscaleData({ ...running(), peers: null })).toBe(false)
    expect(isTailscaleData({ ...running(), peers: [{ ...device('x'), connection: 'derp' }] })).toBe(false)
    expect(isTailscaleData({ ...running(), sources: undefined })).toBe(false)
  })
})

describe('tailscaleState', () => {
  it('maps the backend state', () => {
    expect(tailscaleState(running())).toBe('connected')
    expect(tailscaleState(running({ backendState: 'NeedsLogin' }))).toBe('needsLogin')
    expect(tailscaleState(running({ backendState: 'NoState' }))).toBe('needsLogin')
    expect(tailscaleState(running({ backendState: 'NeedsMachineAuth' }))).toBe('needsApproval')
    expect(tailscaleState(running({ backendState: 'Stopped' }))).toBe('stopped')
    expect(tailscaleState(running({ backendState: 'Starting' }))).toBe('starting')
    expect(tailscaleState(running({ daemon: 'stopped', backendState: '' }))).toBe('daemonDown')
  })

  it('colors warnings', () => {
    expect(stateTone('connected', [])).toBe('ok')
    expect(stateTone('connected', ['DNS is broken'])).toBe('warn')
    expect(stateTone('needsLogin', [])).toBe('warn')
    expect(stateTone('daemonDown', [])).toBe('crit')
    expect(stateTone('stopped', [])).toBe('idle')
  })
})

describe('devices', () => {
  it('puts this NAS first, then online devices by name', () => {
    const rows = deviceRows(running(), 'en')
    expect(rows.map((r) => r.device.name)).toEqual(['maru-nas', 'backup-box', 'laptop', 'phone', 'vps-exit', 'office-pc'])
    expect(rows[0]).toMatchObject({ self: true, device: { online: true } })
    expect(countDevices(rows)).toEqual({ total: 6, online: 5, direct: 2, relay: 1 })
  })

  it('shows this NAS offline when disconnected and leaves it out when logged out', () => {
    expect(deviceRows(running({ backendState: 'Stopped', peers: [] }), 'en')[0].device.online).toBe(false)
    expect(deviceRows(running({ tailnet: undefined, peers: [] }), 'en')).toEqual([])
  })

  it('filters and searches', () => {
    const rows = deviceRows(running(), 'en')
    const names = (r: ReturnType<typeof filterDevices>) => r.map((x) => x.device.name)
    expect(names(filterDevices(rows, 'online', ''))).not.toContain('office-pc')
    expect(names(filterDevices(rows, 'exit', ''))).toEqual(['vps-exit'])
    expect(names(filterDevices(rows, 'all', 'TAG:BACK'))).toEqual(['backup-box'])
    expect(names(filterDevices(rows, 'all', '100.101.102.12'))).toEqual(['vps-exit'])
    expect(names(filterDevices(rows, 'all', 'macos'))).toEqual(['laptop'])
    expect(names(filterDevices(rows, 'all', 'demo@'))).toEqual(['maru-nas', 'laptop'])
  })

  it('finds the exit node and ping targets', () => {
    const d = running()
    expect(exitNodeInUse(d)).toBeUndefined()
    d.peers[2] = { ...d.peers[2], exitNode: true }
    expect(exitNodeInUse(d)?.name).toBe('vps-exit')
    expect(pingTargets(d).map((p) => p.address)).toEqual([
      '100.101.102.111',
      '100.101.102.120',
      '100.101.102.110',
      '100.101.102.150',
    ])
    // IPv4가 없으면 IPv6로 보낸다
    expect(pingTargets(running({ peers: [device('v6', { addresses: ['fd7a:115c:a1e0::7'] })] }))[0].address).toBe(
      'fd7a:115c:a1e0::7',
    )
  })
})

describe('routes and forwarding', () => {
  const prefs = running({
    prefs: {
      hostname: '',
      acceptDns: true,
      acceptRoutes: false,
      shieldsUp: false,
      advertiseRoutes: ['192.168.10.0/24', '10.20.0.0/16'],
      advertiseExitNode: false,
      exitNode: '',
      exitNodeAllowLanAccess: false,
      ssh: false,
      autoUpdate: false,
      updateCheck: true,
      webClient: false,
      snatSubnetRoutes: true,
      statefulFiltering: false,
      netfilterMode: 'on',
      operator: '',
    },
  })

  it('marks approved routes', () => {
    expect(advertisedRoutes(prefs)).toEqual([
      { route: '192.168.10.0/24', approved: true },
      { route: '10.20.0.0/16', approved: false },
    ])
    expect(advertisedRoutes(running())).toEqual([])
  })

  it('warns only when forwarding is known to be off', () => {
    expect(forwardingOff(prefs)).toBe(false)
    expect(forwardingOff({ ...prefs, host: { ipv4Forwarding: false, lan: [] } })).toBe(true)
    expect(forwardingOff({ ...prefs, host: { ipv4Forwarding: true, ipv6Forwarding: false, lan: [] } })).toBe(false)
    expect(forwardingOff({ ...prefs, host: { lan: [] } })).toBe(false)
    const exit = { ...prefs, prefs: { ...prefs.prefs!, advertiseRoutes: [], advertiseExitNode: true } }
    expect(forwardingOff({ ...exit, host: { ipv4Forwarding: true, ipv6Forwarding: false, lan: [] } })).toBe(true)
  })
})

describe('time', () => {
  const now = Date.parse('2026-12-01T12:00:00Z')

  it('counts days left', () => {
    expect(daysUntil('2026-12-08T13:00:00Z', now)).toBe(7)
    expect(daysUntil('2026-11-30T12:00:00Z', now)).toBe(-1)
    expect(daysUntil(undefined, now)).toBeNull()
    expect(daysUntil('soon', now)).toBeNull()
  })

  it('formats last seen', () => {
    expect(lastSeenText('2026-12-01T11:57:00Z', now, 'en')).toBe('3 minutes ago')
    expect(lastSeenText('2026-12-01T09:00:00Z', now, 'en')).toBe('3 hours ago')
    expect(lastSeenText('2026-10-17T12:00:00Z', now, 'ko')).toBe('45일 전')
    expect(lastSeenText('x', now, 'en')).toBeNull()
  })
})

describe('ping', () => {
  it('checks and summarizes results', () => {
    expect(isPingResult({ replies: [{ path: 'derp', via: 'tok', latencyMs: 38 }], timedOut: 0 })).toBe(true)
    expect(isPingResult({ replies: [{ path: 'udp', via: '', latencyMs: 1 }], timedOut: 0 })).toBe(false)
    expect(
      pingOutcome({
        replies: [
          { path: 'derp', via: 'tok', latencyMs: 38 },
          { path: 'direct', via: '192.168.10.30:41641', latencyMs: 4 },
        ],
        timedOut: 1,
      }),
    ).toBe('direct')
    expect(pingOutcome({ replies: [{ path: 'peer-relay', via: 'x', latencyMs: 9 }], timedOut: 0 })).toBe('relay')
    expect(pingOutcome({ replies: [], timedOut: 3 })).toBe('none')
  })
})

describe('isConnectResult', () => {
  it('accepts only https login URLs', () => {
    expect(isConnectResult({ backendState: 'Running' })).toBe(true)
    expect(isConnectResult({ backendState: 'NeedsLogin', authUrl: 'https://login.example.com/a/1f2e3d' })).toBe(true)
    for (const bad of ['javascript:alert(1)', 'http://login.example.com/a/1', 'https://user@login.example.com/a/1', '//x/a']) {
      expect(isConnectResult({ backendState: 'NeedsLogin', authUrl: bad })).toBe(false)
    }
    expect(isConnectResult({ authUrl: 'https://login.example.com/a/1' })).toBe(false)
  })
})
