import { describe, expect, it } from 'vitest'
import { ApiError } from '../../api/client'
import type { ComposeNetwork, ComposeNetworkMember } from '../../api/types.gen'
import { needsConfirm } from '../common/actionSpec'
import { ADDON_ID, rejectedDetail } from './api'
import {
  DEFAULT_NETWORK_SORT,
  EMPTY_NETWORK_FORM,
  NETWORK_CONFIRMS,
  type NetworkAction,
  type NetworkForm,
  canConnect,
  checkConnectIP,
  checkNetworkForm,
  guessProject,
  ipv4Subnets,
  isBlocked,
  isRemovable,
  removePlan,
  matchNetwork,
  matchNetworkFilter,
  networkCounts,
  networkErrorKey,
  networkInput,
  nextNetworkSort,
  parseCIDR,
  parseIPv4,
  parseIPv6,
  pruneTargets,
  pruneWarnings,
  prunedNetworks,
  sortNetworks,
  stoppedCount,
} from './networks'
import { isNetworkDetail, isNetworksResponse } from './networksApi'

function member(name: string, state: ComposeNetworkMember['state'] = 'running', ipAddress?: string): ComposeNetworkMember {
  return { name, state, ...(ipAddress ? { ipAddress } : {}) }
}

function net(name: string, over: Partial<ComposeNetwork> = {}): ComposeNetwork {
  return {
    name,
    driver: 'bridge',
    subnets: [],
    gateways: [],
    builtin: ['bridge', 'host', 'none'].includes(name),
    members: [],
    ...over,
  }
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

describe('조작 확인', () => {
  it('manifest의 Confirm과 같다', () => {
    for (const [action, confirm] of Object.entries(NETWORK_CONFIRMS) as [NetworkAction, boolean][]) {
      expect(needsConfirm(ADDON_ID, action), action).toBe(confirm)
    }
  })
})

describe('거르기·찾기', () => {
  const list = [
    net('bridge', { members: [member('web')] }),
    net('none'),
    net('media_net', { subnets: ['10.91.1.0/24'], gateways: ['10.91.1.1'], members: [member('db', 'exited')] }),
    net('lan', { driver: 'macvlan', parent: 'eth0', subnets: ['192.0.2.0/24'] }),
  ]
  it('사용 여부', () => {
    expect(list.filter((n) => matchNetworkFilter(n, 'used')).map((n) => n.name)).toEqual(['bridge', 'media_net'])
    // 기본 네트워크는 사용 안 함에 넣지 않는다.
    expect(list.filter((n) => matchNetworkFilter(n, 'unused')).map((n) => n.name)).toEqual(['lan'])
    expect(list.filter((n) => matchNetworkFilter(n, 'all'))).toHaveLength(4)
    expect(networkCounts(list)).toEqual({ count: 4, unused: 1 })
  })
  it('찾기는 이름·드라이버·상위 인터페이스·서브넷·게이트웨이·컨테이너', () => {
    const find = (q: string) => list.filter((n) => matchNetwork(n, q)).map((n) => n.name)
    expect(find('')).toHaveLength(4)
    expect(find('MACVLAN')).toEqual(['lan'])
    expect(find('eth0')).toEqual(['lan'])
    expect(find('10.91.1.1')).toEqual(['media_net'])
    expect(find('db')).toEqual(['media_net'])
    expect(find('nothing')).toEqual([])
  })
  it('삭제할 수 있는지', () => {
    expect(isRemovable(net('lan'))).toBe(true)
    expect(isRemovable(net('bridge'))).toBe(false)
    expect(isRemovable(net('media_net', { members: [member('db', 'exited')] }))).toBe(false)
    expect(isBlocked(net('media_net', { members: [member('db', 'exited')] }))).toBe(true)
    expect(isBlocked(net('bridge', { members: [member('web')] }))).toBe(false)
    const plan = removePlan([net('lan'), net('media_net', { members: [member('db', 'exited')] }), net('bridge'), net('old')])
    expect(plan.ok.map((n) => n.name)).toEqual(['lan', 'old'])
    expect(plan.blocked.map((n) => n.name)).toEqual(['media_net'])
    expect(canConnect(net('host'))).toBe(false)
    expect(canConnect(net('none'))).toBe(false)
    expect(canConnect(net('bridge'))).toBe(true)
    expect(stoppedCount(net('x', { members: [member('a'), member('b', 'exited'), member('c', 'unknown')] }))).toBe(2)
  })
})

describe('정렬', () => {
  const list = [
    net('b', { driver: 'macvlan', subnets: ['192.0.2.0/24'], members: [member('x')] }),
    net('a', { subnets: ['10.90.2.0/24'] }),
    net('c', { subnets: ['fd00::/64'], members: [member('x'), member('y')] }),
    net('d'),
    net('e', { subnets: ['10.90.10.0/24'] }),
  ]
  const names = (s: typeof DEFAULT_NETWORK_SORT) => sortNetworks(list, s, compare).map((n) => n.name)
  it('이름·드라이버·연결 수', () => {
    expect(names(DEFAULT_NETWORK_SORT)).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(names({ key: 'name', dir: 'desc' })).toEqual(['e', 'd', 'c', 'b', 'a'])
    expect(names({ key: 'driver', dir: 'asc' })).toEqual(['a', 'c', 'd', 'e', 'b'])
    expect(names({ key: 'members', dir: 'desc' })).toEqual(['c', 'b', 'a', 'd', 'e'])
  })
  it('서브넷은 주소 값 순서이고 서브넷이 없으면 늘 뒤', () => {
    expect(names({ key: 'subnet', dir: 'asc' })).toEqual(['a', 'e', 'b', 'c', 'd'])
    expect(names({ key: 'subnet', dir: 'desc' })).toEqual(['c', 'b', 'e', 'a', 'd'])
  })
  it('다음 정렬', () => {
    expect(nextNetworkSort(DEFAULT_NETWORK_SORT, 'name')).toEqual({ key: 'name', dir: 'desc' })
    expect(nextNetworkSort(DEFAULT_NETWORK_SORT, 'members')).toEqual({ key: 'members', dir: 'desc' })
    expect(nextNetworkSort(DEFAULT_NETWORK_SORT, 'subnet')).toEqual({ key: 'subnet', dir: 'asc' })
  })
})

describe('프로젝트 추정', () => {
  const projects = ['cloud', 'cloud_sync', 'dns']
  it('"<프로젝트>_"로 시작하는 가장 긴 이름', () => {
    expect(guessProject(net('cloud_default'), projects)).toBe('cloud')
    expect(guessProject(net('cloud_sync_default'), projects)).toBe('cloud_sync')
    expect(guessProject(net('dns_backend'), projects)).toBe('dns')
    expect(guessProject(net('dns'), projects)).toBeNull()
    expect(guessProject(net('dns_'), projects)).toBeNull()
    expect(guessProject(net('dnsx_default'), projects)).toBeNull()
    expect(guessProject(net('bridge'), ['bridge'])).toBeNull()
  })
})

describe('모두 지우기', () => {
  const list = [
    net('bridge'),
    net('lan'),
    net('old', { members: [member('db', 'exited')] }),
    net('live', { members: [member('web'), member('db', 'exited')] }),
    net('paused', { members: [member('p', 'paused')] }),
    net('unknown', { members: [member('u', 'unknown')] }),
    net('stale', { members: [member('s', 'exited', '10.91.1.5')] }),
  ]
  it('살아 있는 연결이 없는 네트워크가 대상', () => {
    expect(pruneTargets(list).map((n) => n.name)).toEqual(['lan', 'old'])
    expect(pruneWarnings(list).map((n) => n.name)).toEqual(['old'])
  })
  it('상태를 모르거나 IP가 있는 연결은 살아 있는 것으로 본다', () => {
    // 컨테이너 목록을 받지 못하면 모든 연결이 unknown이다. 실행 중인 컨테이너가 연결된 네트워크를 대상에 넣지 않는다.
    const unknown = [net('a', { members: [member('web', 'unknown', '10.91.1.2')] }), net('b', { members: [member('db', 'unknown')] })]
    expect(pruneTargets(unknown)).toEqual([])
    expect(pruneWarnings(unknown)).toEqual([])
  })
  it('지운 네트워크 이름 읽기', () => {
    expect(prunedNetworks('Deleted Networks:\nlan\nold\n')).toEqual(['lan', 'old'])
    expect(prunedNetworks('')).toEqual([])
    expect(prunedNetworks('WARNING! something\nDeleted Networks:\r\nlan\r\n\r\n')).toEqual(['lan'])
    expect(prunedNetworks('lan\n')).toEqual([])
  })
})

describe('주소 읽기(Go net/netip와 같게)', () => {
  it('IPv4', () => {
    expect(parseIPv4('10.30.0.1')).toBe(0x0a1e0001n)
    expect(parseIPv4('0.0.0.0')).toBe(0n)
    expect(parseIPv4('255.255.255.255')).toBe(0xffffffffn)
    for (const bad of ['', '10.30.0', '10.30.0.1.2', '10.30.0.256', '10.030.0.1', '10.30.0.-1', ' 10.30.0.1', '1e1.0.0.1', '::1']) {
      expect(parseIPv4(bad), bad).toBeNull()
    }
  })
  it('IPv6', () => {
    expect(parseIPv6('::1')).toBe(1n)
    expect(parseIPv6('::')).toBe(0n)
    expect(parseIPv6('2001:db8::1')).toBe((0x20010db8n << 96n) | 1n)
    expect(parseIPv6('1:2:3:4:5:6:7:8')).not.toBeNull()
    expect(parseIPv6('1:2:3:4:5:6:7::')).not.toBeNull()
    expect(parseIPv6('64:ff9b::192.0.2.1')).toBe((0x64ff9bn << 96n) | 0xc0000201n)
    for (const bad of [
      '',
      '1',
      '10.30.0.1',
      ':1::',
      '1:::2',
      '1::2::3',
      '1:2:3:4:5:6:7:8:9',
      '1:2:3:4:5:6:7:8::',
      '12345::',
      'fe80::1%eth0',
      '::ffff:192.0.2.1',
      '::ffff:c000:201',
      '::192.0.2.256',
    ]) {
      expect(parseIPv6(bad), bad).toBeNull()
    }
  })
  it('CIDR', () => {
    expect(parseCIDR('10.30.0.0/24', false)).toEqual({ v6: false, addr: 0x0a1e0000n, bits: 24 })
    expect(parseCIDR('fd00:30::/64', true)?.bits).toBe(64)
    expect(parseCIDR('0.0.0.0/0', false)).not.toBeNull()
    for (const bad of ['10.30.0.1/24', '10.30.0.0', '10.30.0.0/33', '10.30.0.0/024', '10.30.0.0/', '10.30.0.0/24/1', 'fd00::/64']) {
      expect(parseCIDR(bad, false), bad).toBeNull()
    }
    expect(parseCIDR('10.30.0.0/24', true)).toBeNull()
    expect(parseCIDR('fd00::1/64', true)).toBeNull()
    expect(parseCIDR('10.30.0.1/24', false, false)?.addr).toBe(0x0a1e0000n)
  })
})

describe('새 네트워크 입력 검사(백엔드 NetworkCreateParams와 같은 규칙)', () => {
  const form = (over: Partial<NetworkForm>): NetworkForm => ({ ...EMPTY_NETWORK_FORM, name: 'apps', ...over })
  const check = (over: Partial<NetworkForm>) => checkNetworkForm(form(over), (n) => n === 'lan')

  it('맞는 입력', () => {
    expect(check({})).toEqual({})
    expect(
      check({
        subnet: '10.30.0.0/24',
        gateway: '10.30.0.1',
        ipRange: '10.30.0.128/25',
        auxAddresses: 'nas=10.30.0.5, printer=10.30.0.6,',
        ipv6: true,
        subnet6: 'fd00:30::/64',
        gateway6: 'fd00:30::1',
      }),
    ).toEqual({})
    expect(check({ driver: 'macvlan', parent: 'eth0.20', mode: 'bridge' })).toEqual({})
    expect(check({ driver: 'ipvlan', parent: 'eth1', mode: 'l3' })).toEqual({})
    // 꺼진 IPv6의 값과 bridge의 상위 인터페이스는 보지 않는다.
    expect(check({ ipv6: false, subnet6: 'nope', parent: 'bad name' })).toEqual({})
  })
  it('이름', () => {
    expect(check({ name: '' }).name).toBe('required')
    expect(check({ name: '  ' }).name).toBe('required')
    expect(check({ name: 'lan' }).name).toBe('taken')
    for (const bad of ['-x', 'a b', 'a;b', 'a$(id)', '_x', 'a'.repeat(129)]) {
      expect(check({ name: bad }).name, bad).toBe('name')
    }
  })
  it('상위 인터페이스와 모드', () => {
    expect(check({ driver: 'macvlan' }).parent).toBe('required')
    expect(check({ driver: 'macvlan', parent: 'eth0;reboot' }).parent).toBe('parent')
    expect(check({ driver: 'macvlan', parent: 'a'.repeat(16) }).parent).toBe('parent')
    expect(check({ driver: 'ipvlan', parent: 'eth0', mode: 'bridge' }).mode).toBe('mode')
  })
  it('IPv4 서브넷·게이트웨이·IP 범위', () => {
    expect(check({ subnet: '10.30.0.1/24' }).subnet).toBe('subnet')
    expect(check({ subnet: 'fd00::/64' }).subnet).toBe('subnet')
    expect(check({ gateway: '10.30.0.1' }).gateway).toBe('needsSubnet')
    expect(check({ subnet: '10.30.0.0/24', gateway: '10.31.0.1' }).gateway).toBe('outside')
    expect(check({ subnet: '10.30.0.0/24', gateway: '10.30.0' }).gateway).toBe('ipv4')
    expect(check({ subnet: '10.30.0.0/24', ipRange: '10.30.0.0/23' }).ipRange).toBe('outside')
    expect(check({ subnet: '10.30.0.0/24', ipRange: '10.30.1.0/25' }).ipRange).toBe('outside')
    expect(check({ subnet: '10.30.0.0/24', ipRange: '10.30.0.1/25' }).ipRange).toBe('cidr')
    expect(check({ ipRange: '10.30.0.0/25' }).ipRange).toBe('needsSubnet')
    // 서브넷이 잘못됐으면 게이트웨이에는 오류를 더하지 않는다.
    expect(check({ subnet: 'x', gateway: '10.30.0.1' })).toEqual({ subnet: 'subnet' })
  })
  it('IPv6', () => {
    expect(check({ ipv6: true, subnet6: '10.30.0.0/24' }).subnet6).toBe('subnet6')
    expect(check({ ipv6: true, subnet6: '::ffff:0:0/96' }).subnet6).toBe('subnet6')
    expect(check({ ipv6: true, gateway6: 'fd00:30::1' }).gateway6).toBe('needsSubnet')
    expect(check({ ipv6: true, subnet6: 'fd00:30::/64', gateway6: 'fd00:31::1' }).gateway6).toBe('outside')
    expect(check({ ipv6: true, subnet6: 'fd00:30::/64', gateway6: 'fe80::1%eth0' }).gateway6).toBe('ipv6')
  })
  it('보조 주소', () => {
    const s = { subnet: '10.30.0.0/24' }
    expect(check({ ...s, auxAddresses: 'nas' }).auxAddresses).toBe('aux')
    expect(check({ ...s, auxAddresses: '-x=10.30.0.5' }).auxAddresses).toBe('aux')
    expect(check({ ...s, auxAddresses: 'nas=10.30.0' }).auxAddresses).toBe('aux')
    expect(check({ ...s, auxAddresses: 'nas=10.30.0.5,nas=10.30.0.6' }).auxAddresses).toBe('auxDuplicate')
    expect(check({ ...s, auxAddresses: 'nas=10.31.0.5' }).auxAddresses).toBe('outside')
    expect(check({ auxAddresses: 'nas=10.30.0.5' }).auxAddresses).toBe('needsSubnet')
    expect(check({ ...s, auxAddresses: 'v6=fd00:30::5' }).auxAddresses).toBe('needsSubnet')
    expect(check({ ...s, ipv6: true, subnet6: 'fd00:30::/64', auxAddresses: 'v6=fd00:30::5' })).toEqual({})
    const many = Array.from({ length: 17 }, (_, i) => `h${i}=10.30.0.${i + 10}`).join(',')
    expect(check({ ...s, auxAddresses: many }).auxAddresses).toBe('auxMany')
  })
  it('보낼 입력은 쓰지 않는 칸을 비운다', () => {
    expect(
      networkInput(form({ name: ' apps ', parent: 'eth0', mode: 'l2', internal: true, subnet6: 'fd00::/64', auxAddresses: ' a=1.2.3.4 ,, ' })),
    ).toEqual({
      driver: 'bridge',
      parent: '',
      mode: '',
      internal: true,
      subnet: '',
      gateway: '',
      ipRange: '',
      auxAddresses: 'a=1.2.3.4',
      ipv6: false,
      subnet6: '',
      gateway6: '',
    })
    const mac = networkInput(form({ driver: 'macvlan', parent: ' eth0 ', mode: 'vepa', internal: true, ipv6: true, subnet6: 'fd00::/64' }))
    expect(mac).toMatchObject({ driver: 'macvlan', parent: 'eth0', mode: 'vepa', internal: false, ipv6: true, subnet6: 'fd00::/64' })
  })
})

describe('연결할 때의 고정 IP', () => {
  const subnets = ['10.91.1.0/24', 'fd00:91::/64']
  it('비우면 docker가 고른다', () => {
    expect(checkConnectIP('', subnets)).toBeNull()
    expect(checkConnectIP(' 10.91.1.50 ', subnets)).toBeNull()
    expect(checkConnectIP('10.91.2.50', subnets)).toBe('outside')
    expect(checkConnectIP('fd00:91::5', subnets)).toBe('ipv4')
    expect(checkConnectIP('10.91.1.50', [])).toBe('outside')
    expect(ipv4Subnets({ subnets })).toEqual(['10.91.1.0/24'])
  })
})

describe('응답 모양', () => {
  it('목록', () => {
    const ok = {
      sources: ['compose'],
      runtimeStopped: false,
      networks: [net('lan', { parent: 'eth0', mode: 'bridge', members: [member('web', 'running', '192.0.2.80')] })],
      containers: [{ name: 'web', state: 'running', networks: ['lan'] }],
    }
    expect(isNetworksResponse(ok)).toBe(true)
    expect(isNetworksResponse({ ...ok, networks: [{ ...ok.networks[0], members: [{ name: 'web', state: 'odd' }] }] })).toBe(false)
    expect(isNetworksResponse({ ...ok, containers: undefined })).toBe(false)
  })
  it('상세 정보', () => {
    const d = {
      parsed: true,
      id: 'x',
      name: 'lan',
      driver: 'macvlan',
      scope: 'local',
      internal: false,
      attachable: false,
      ipv6: false,
      ipam: [{ subnet: '192.0.2.0/24', auxAddresses: [] }],
      options: [{ name: 'parent', value: 'eth0' }],
      labels: [],
      endpoints: [{ name: 'web', ipv4Address: '192.0.2.80/24' }],
      raw: '[]',
    }
    expect(isNetworkDetail(d)).toBe(true)
    expect(isNetworkDetail({ ...d, ipam: [{ subnet: 1 }] })).toBe(false)
  })
})

describe('실패 문구', () => {
  it('코드와 상태로 고른다', () => {
    expect(networkErrorKey(new ApiError(409, 'x', 'job_busy'))).toBe('containerManager.error.busy')
    expect(networkErrorKey(new ApiError(409, 'x', 'compose_rejected'))).toBe('containerManager.networks.failure.inUse')
    const rejected = new ApiError(422, 'x', 'compose_rejected', undefined, undefined, { detail: 'Error response from daemon: …' })
    expect(networkErrorKey(rejected)).toBe('containerManager.networks.failure.rejected')
    expect(rejectedDetail(rejected)).toBe('Error response from daemon: …')
    expect(networkErrorKey(new ApiError(409, 'x', 'compose_name_taken'))).toBe('containerManager.networks.errors.taken')
    expect(networkErrorKey(new ApiError(400, 'x', 'bad_request'))).toBe('containerManager.networks.failure.changed')
    expect(networkErrorKey(new ApiError(504, 'x', 'action_timeout'))).toBe('actions.error.action_timeout')
    expect(networkErrorKey(new Error('offline'))).toBe('actions.error.unknown')
    expect(rejectedDetail(new ApiError(400, 'x', 'bad_request'))).toBeUndefined()
  })
})
