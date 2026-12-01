import { describe, expect, it } from 'vitest'
import type { TailscaleData, TailscaleDevice, TailscalePrefs } from '../../api/types.gen'
import {
  changedKeys,
  checkRoute,
  exitConflict,
  lanOverlaps,
  overlaps,
  parsePrefix,
  pickExitNode,
  settingsDiff,
  settingsWarnings,
  suggestedRoutes,
  validHostname,
} from './settings'

// 값은 모두 합성이다(문서용 주소 범위와 가짜 테일넷).
function device(name: string, over: Partial<TailscaleDevice> = {}): TailscaleDevice {
  return {
    id: `id-${name}`,
    name,
    hostName: name,
    dnsName: `${name}.tailnet-demo.ts.net`,
    os: 'linux',
    addresses: ['100.101.102.110'],
    online: true,
    connection: 'direct',
    rxBytes: 0,
    txBytes: 0,
    ...over,
  }
}

const prefs: TailscalePrefs = {
  hostname: '',
  acceptDns: false,
  acceptRoutes: false,
  shieldsUp: false,
  advertiseRoutes: ['192.168.10.0/24'],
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
}

function data(over: Partial<TailscaleData> = {}): TailscaleData {
  return {
    sources: ['tailscale-cli'],
    daemon: 'running',
    backendState: 'Running',
    version: '1.104.7',
    viaTailnet: false,
    exitNodeApproved: false,
    peers: [
      device('vps-exit', { addresses: ['100.101.102.120', 'fd7a:115c:a1e0::7801'], exitNodeOption: true }),
      device('office-router', { addresses: ['100.101.102.130'], routes: ['192.168.10.0/24', '10.20.0.0/16'] }),
    ],
    health: [],
    prefs,
    host: {
      ipv4Forwarding: false,
      ipv6Forwarding: true,
      lan: [
        { interface: 'eth0', subnet: '192.168.10.0/24' },
        { interface: 'eth0', subnet: '2001:db8:10::/64' },
      ],
    },
    ...over,
  }
}

describe('settingsDiff', () => {
  it('keeps only values that differ from the current settings', () => {
    expect(settingsDiff(prefs, {})).toEqual({})
    expect(settingsDiff(prefs, { acceptDns: false, ssh: true, hostname: '' })).toEqual({ ssh: true })
    // 경로는 순서와 상관없이 같은 집합이면 바뀌지 않았다.
    const two = { ...prefs, advertiseRoutes: ['192.168.10.0/24', '10.0.0.0/8'] }
    expect(settingsDiff(two, { advertiseRoutes: ['10.0.0.0/8', '192.168.10.0/24'] })).toEqual({})
    expect(settingsDiff(two, { advertiseRoutes: [] })).toEqual({ advertiseRoutes: [] })
    expect([...changedKeys(prefs, { ssh: true, exitNode: '100.101.102.120' })]).toEqual(['exitNode', 'ssh'])
  })
})

describe('parsePrefix and overlaps', () => {
  it('reads IPv4 and IPv6 CIDRs', () => {
    expect(parsePrefix('192.168.10.0/24')).toEqual({ v6: false, addr: 0xc0a80a00n, bits: 24 })
    expect(parsePrefix('2001:db8::/32')?.bits).toBe(32)
    for (const bad of ['192.168.10.0', '192.168.10.0/33', '1.2.3/8', '01.2.3.4/8', '::ffff:1.2.3.4/120', 'fe80::1%eth0/64', 'x/8']) {
      expect(parsePrefix(bad)).toBeNull()
    }
  })

  it('compares prefixes of the same family only', () => {
    const p = (s: string) => parsePrefix(s)!
    expect(overlaps(p('10.0.0.0/8'), p('10.20.0.0/16'))).toBe(true)
    expect(overlaps(p('10.20.0.0/16'), p('10.0.0.0/8'))).toBe(true)
    expect(overlaps(p('10.0.0.0/8'), p('11.0.0.0/8'))).toBe(false)
    expect(overlaps(p('2001:db8::/32'), p('2001:db8:10::/64'))).toBe(true)
    expect(overlaps(p('0.0.0.0/0'), p('::/0'))).toBe(false)
  })
})

describe('checkRoute', () => {
  it('returns the canonical form the backend expects', () => {
    expect(checkRoute(' 10.20.0.0/16 ', [])).toEqual({ route: '10.20.0.0/16' })
    expect(checkRoute('2001:DB8:0:0::/64', [])).toEqual({ route: '2001:db8::/64' })
    expect(checkRoute('2001:db8:0:1:0:0:0:0/64', [])).toEqual({ route: '2001:db8:0:1::/64' })
    // 길이가 같은 0 묶음은 앞쪽을 줄이고, 0 하나는 줄이지 않는다(Go netip과 같다).
    expect(checkRoute('2001:db8:1:0:0:1::/96', [])).toEqual({ route: '2001:db8:1::1:0:0/96' })
    expect(checkRoute('2001:db8:0:1:0:2:0:3/128', [])).toEqual({ route: '2001:db8:0:1:0:2:0:3/128' })
  })

  it('rejects what the backend rejects', () => {
    expect(checkRoute('10.20.0.1/16', [])).toEqual({ error: 'hostBits' })
    expect(checkRoute('0.0.0.0/0', [])).toEqual({ error: 'default' })
    expect(checkRoute('::/0', [])).toEqual({ error: 'default' })
    expect(checkRoute('100.100.0.0/16', [])).toEqual({ error: 'tailscale' })
    expect(checkRoute('64.0.0.0/2', [])).toEqual({ error: 'tailscale' })
    expect(checkRoute('fd7a:115c:a1e0:ab12::/64', [])).toEqual({ error: 'tailscale' })
    expect(checkRoute('192.168.10.0/24', ['192.168.10.0/24'])).toEqual({ error: 'duplicate' })
    expect(checkRoute('lan', [])).toEqual({ error: 'format' })
    const full = Array.from({ length: 64 }, (_, i) => `10.${i}.0.0/16`)
    expect(checkRoute('172.16.0.0/12', full)).toEqual({ error: 'tooMany' })
  })
})

describe('validHostname', () => {
  it('matches the backend rule', () => {
    for (const ok of ['', 'nas', 'maru-nas', 'a1', 'a'.repeat(63)]) expect(validHostname(ok)).toBe(true)
    for (const bad of ['-nas', 'nas-', 'Maru', 'maru_nas', 'maru.nas', 'a'.repeat(64)]) expect(validHostname(bad)).toBe(false)
  })
})

describe('lanOverlaps and suggestedRoutes', () => {
  it('finds approved peer routes that cover this LAN', () => {
    expect(lanOverlaps(data())).toEqual([{ device: 'office-router', route: '192.168.10.0/24', subnet: '192.168.10.0/24' }])
    expect(lanOverlaps(data({ host: undefined }))).toEqual([])
  })

  it('suggests LAN subnets not advertised yet', () => {
    expect(suggestedRoutes(data(), ['192.168.10.0/24'])).toEqual([{ subnet: '2001:db8:10::/64', iface: 'eth0' }])
    expect(suggestedRoutes(data(), [])).toHaveLength(2)
  })
})

describe('settingsWarnings', () => {
  it('warns only for risky changes', () => {
    const d = data()
    expect(settingsWarnings(prefs, { acceptRoutes: false, ssh: false }, d)).toEqual([])
    expect(settingsWarnings(prefs, { acceptRoutes: true }, d)).toEqual([
      {
        key: 'acceptRoutes',
        kind: 'lanOverlap',
        overlap: { device: 'office-router', route: '192.168.10.0/24', subnet: '192.168.10.0/24' },
      },
    ])
    expect(settingsWarnings(prefs, { ssh: true, autoUpdate: true, acceptDns: true }, d).map((w) => w.kind)).toEqual([
      'acceptDns',
      'ssh',
      'autoUpdate',
    ])
  })

  it('warns about blocking incoming connections only through Tailscale', () => {
    expect(settingsWarnings(prefs, { shieldsUp: true }, data())).toEqual([])
    expect(settingsWarnings(prefs, { shieldsUp: true }, data({ viaTailnet: true }))).toEqual([{ key: 'shieldsUp', kind: 'shieldsUpRemote' }])
  })

  it('warns when forwarding needed by the advertisement is off', () => {
    // IPv4 포워딩이 꺼져 있다.
    expect(settingsWarnings(prefs, { advertiseRoutes: ['192.168.10.0/24', '10.20.0.0/16'] }, data())).toEqual([
      { key: 'advertiseRoutes', kind: 'forwarding' },
    ])
    // IPv6 경로만이면 IPv6 포워딩만 본다.
    expect(settingsWarnings(prefs, { advertiseRoutes: ['2001:db8:10::/64'] }, data())).toEqual([])
    expect(settingsWarnings(prefs, { advertiseExitNode: true }, data())).toEqual([
      { key: 'advertiseExitNode', kind: 'forwarding' },
    ])
    // 모두 거두는 것은 경고하지 않는다.
    expect(settingsWarnings(prefs, { advertiseRoutes: [] }, data())).toEqual([])
  })

  it('names the exit node and warns when LAN access is off', () => {
    expect(settingsWarnings(prefs, { exitNode: '100.101.102.120', exitNodeAllowLanAccess: true }, data())).toEqual([
      { key: 'exitNode', kind: 'exitNode', name: 'vps-exit' },
    ])
    expect(settingsWarnings(prefs, { exitNode: '100.101.102.120' }, data())).toEqual([
      { key: 'exitNode', kind: 'exitNode', name: 'vps-exit' },
      { key: 'exitNode', kind: 'exitNodeNoLan' },
    ])
    const using = { ...prefs, exitNode: '100.101.102.120', exitNodeAllowLanAccess: true }
    expect(settingsWarnings(using, { exitNodeAllowLanAccess: false }, data())).toEqual([
      { key: 'exitNodeAllowLanAccess', kind: 'exitNodeNoLan' },
    ])
    expect(settingsWarnings(using, { exitNode: '' }, data())).toEqual([])
  })
})

describe('exit node draft', () => {
  it('turns LAN access on when starting to use an exit node', () => {
    expect(pickExitNode(prefs, {}, '100.101.102.120')).toEqual({ exitNode: '100.101.102.120', exitNodeAllowLanAccess: true })
    expect(pickExitNode(prefs, { exitNodeAllowLanAccess: false }, '100.101.102.120')).toEqual({
      exitNode: '100.101.102.120',
      exitNodeAllowLanAccess: false,
    })
    const using = { ...prefs, exitNode: 'auto:any' }
    expect(pickExitNode(using, {}, '100.101.102.120')).toEqual({ exitNode: '100.101.102.120' })
    expect(pickExitNode(prefs, {}, '')).toEqual({ exitNode: '' })
    expect(pickExitNode(prefs, { exitNode: '100.101.102.120', exitNodeAllowLanAccess: true }, '')).toEqual({ exitNode: '' })
  })

  it('detects using and offering an exit node at once', () => {
    expect(exitConflict(prefs, {})).toBe(false)
    expect(exitConflict(prefs, { exitNode: '100.101.102.120', advertiseExitNode: true })).toBe(true)
    expect(exitConflict({ ...prefs, exitNode: 'auto:any' }, { advertiseExitNode: true })).toBe(true)
  })
})
