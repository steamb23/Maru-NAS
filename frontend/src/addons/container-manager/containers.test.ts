import { describe, expect, it } from 'vitest'
import type { ComposeContainerInfo, ComposeContainerStats } from '../../api/types.gen'
import type { ConnectionStatus } from '../common/sharedPoll'
import {
  type ContainerCommand,
  CONTAINER_COMMANDS,
  DEFAULT_CONTAINER_SORT,
  applicable,
  commandEnabled,
  containerBadge,
  countUp,
  exitCode,
  isSecretName,
  matchContainer,
  matchFilter,
  nextContainerSort,
  pruneResult,
  reachedAfter,
  sortContainers,
  splitTimestamp,
  statsMap,
  pickStats,
} from './containers'
import { logPieces, portLabel } from './projects'

function info(name: string, over: Partial<ComposeContainerInfo> = {}): ComposeContainerInfo {
  return { id: name, name, image: `example/${name}:1`, state: 'running', status: 'Up 1 hour', ports: [], networks: [], ...over }
}

function stat(name: string, cpu: number, memoryUsed: number): ComposeContainerStats {
  return { name, cpu, memoryUsed, memoryLimit: 8 << 30, netIn: 0, netOut: 0, blockIn: 0, blockOut: 0, pids: 1 }
}

const compare = new Intl.Collator('en', { sensitivity: 'base', numeric: true }).compare

describe('container commands', () => {
  it('match the backend action names', () => {
    // 백엔드 containers.go의 containerCommands와 같다.
    expect(Object.keys(CONTAINER_COMMANDS).sort()).toEqual([
      'container-pause',
      'container-remove',
      'container-restart',
      'container-start',
      'container-stop',
      'container-unpause',
    ])
  })

  it('are enabled only in states docker accepts', () => {
    const table: [ComposeContainerInfo['state'], ContainerCommand[]][] = [
      ['running', ['container-stop', 'container-restart', 'container-pause']],
      ['paused', ['container-stop', 'container-unpause']],
      ['restarting', ['container-stop', 'container-restart']],
      ['exited', ['container-start', 'container-restart', 'container-remove']],
      ['created', ['container-start', 'container-restart', 'container-remove']],
      ['dead', ['container-start', 'container-remove']],
      ['removing', []],
      ['unknown', []],
    ]
    for (const [state, allowed] of table) {
      const got = (Object.keys(CONTAINER_COMMANDS) as ContainerCommand[]).filter((c) => commandEnabled(c, { state }))
      expect(got.sort(), state).toEqual([...allowed].sort())
    }
  })

  it('keep only the containers a command can act on', () => {
    const list = [info('a'), info('b', { state: 'exited' }), info('c', { state: 'paused' })]
    expect(applicable('container-start', list).map((c) => c.name)).toEqual(['b'])
    expect(applicable('container-stop', list).map((c) => c.name)).toEqual(['a', 'c'])
    expect(applicable('container-remove', [info('a')])).toEqual([])
  })

  it('know when the list shows the result', () => {
    expect(reachedAfter('container-stop', info('a'))).toBe(false)
    expect(reachedAfter('container-stop', info('a', { state: 'exited' }))).toBe(true)
    expect(reachedAfter('container-start', info('a'))).toBe(true)
    expect(reachedAfter('container-pause', info('a', { state: 'paused' }))).toBe(true)
    expect(reachedAfter('container-remove', info('a', { state: 'exited' }))).toBe(false)
    // 목록에서 사라지면 끝난 것이다.
    expect(reachedAfter('container-remove', undefined)).toBe(true)
  })
})

describe('containerBadge', () => {
  it('shows health and exit codes', () => {
    expect(containerBadge(info('a', { health: 'healthy' }))).toEqual({ kind: 'healthy', level: 'ok' })
    expect(containerBadge(info('a', { health: 'unhealthy' }))).toEqual({ kind: 'unhealthy', level: 'crit' })
    expect(containerBadge(info('a', { health: 'starting' }))).toEqual({ kind: 'starting', level: 'warn' })
    expect(containerBadge(info('a'))).toEqual({ kind: 'running', level: 'ok' })
    expect(containerBadge(info('a', { state: 'exited', status: 'Exited (137) 2 hours ago' })).level).toBe('warn')
    expect(containerBadge(info('a', { state: 'exited', status: 'Exited (0) 5 days ago' })).level).toBe('idle')
    expect(containerBadge(info('a', { state: 'unknown' }))).toEqual({ kind: 'unknown', level: 'none' })
  })

  it('reads the exit code', () => {
    expect(exitCode('Exited (1) 3 seconds ago')).toBe(1)
    expect(exitCode('Exited (-1) now')).toBe(-1)
    expect(exitCode('Up 3 days')).toBeNull()
  })
})

describe('filter and find', () => {
  it('splits up and stopped containers', () => {
    const list = [info('a'), info('b', { state: 'paused' }), info('c', { state: 'exited' }), info('d', { state: 'created' })]
    expect(list.filter((c) => matchFilter(c, 'running')).map((c) => c.name)).toEqual(['a', 'b'])
    expect(list.filter((c) => matchFilter(c, 'stopped')).map((c) => c.name)).toEqual(['c', 'd'])
    expect(list.filter((c) => matchFilter(c, 'all'))).toHaveLength(4)
    expect(countUp(list)).toBe(2)
  })

  it('matches name, image, project and service', () => {
    const c = info('cloud-db-1', { image: 'example/mariadb:11', project: 'cloud', service: 'db' })
    for (const q of ['', 'DB-1', 'mariadb', 'cloud', ' db ']) expect(matchContainer(c, q), q).toBe(true)
    expect(matchContainer(c, 'media')).toBe(false)
    expect(matchContainer(info('x'), 'cloud')).toBe(false)
  })
})

describe('sortContainers', () => {
  const list = [
    info('web'),
    info('db', { state: 'exited', image: 'a/db:1' }),
    info('cache', { state: 'paused', ports: [{ published: 0, target: 6379, protocol: 'tcp', addresses: [] }] }),
    info('app', { ports: [{ published: 8080, target: 80, protocol: 'tcp', addresses: [] }] }),
  ]
  const stats = statsMap([stat('web', 12.5, 100), stat('app', 1, 900)])
  const names = (key: (typeof DEFAULT_CONTAINER_SORT)['key'], dir: 'asc' | 'desc') =>
    sortContainers(list, { key, dir }, compare, stats).map((c) => c.name)

  it('puts running containers first by default', () => {
    expect(names(DEFAULT_CONTAINER_SORT.key, DEFAULT_CONTAINER_SORT.dir)).toEqual(['app', 'web', 'cache', 'db'])
  })

  it('sorts by CPU and memory, missing values last', () => {
    expect(names('cpu', 'desc')).toEqual(['web', 'app', 'cache', 'db'])
    expect(names('cpu', 'asc')).toEqual(['app', 'web', 'cache', 'db'])
    expect(names('memory', 'desc')).toEqual(['app', 'web', 'cache', 'db'])
  })

  it('sorts by name, image and port', () => {
    expect(names('name', 'desc')).toEqual(['web', 'db', 'cache', 'app'])
    expect(names('image', 'asc')[0]).toBe('db')
    expect(names('ports', 'asc')).toEqual(['cache', 'app', 'db', 'web'])
  })

  it('picks the default direction per column', () => {
    expect(nextContainerSort(DEFAULT_CONTAINER_SORT, 'cpu')).toEqual({ key: 'cpu', dir: 'desc' })
    expect(nextContainerSort(DEFAULT_CONTAINER_SORT, 'name')).toEqual({ key: 'name', dir: 'asc' })
    expect(nextContainerSort({ key: 'name', dir: 'asc' }, 'name')).toEqual({ key: 'name', dir: 'desc' })
  })
})

describe('pruneResult', () => {
  it('counts deleted containers and reads the reclaimed space', () => {
    const out = `Deleted Containers:\n${'a'.repeat(64)}\n${'b'.repeat(64)}\n\nTotal reclaimed space: 12.3MB\n`
    expect(pruneResult(out)).toEqual({ count: 2, reclaimed: '12.3MB' })
    expect(pruneResult('Total reclaimed space: 0B\n')).toEqual({ count: 0, reclaimed: '0B' })
    // "명령 보이기"가 붙인 머리 줄은 세지 않는다.
    expect(pruneResult('docker container prune --force\n\nTotal reclaimed space: 0B')).toEqual({ count: 0, reclaimed: '0B' })
  })
})

describe('logs and secrets', () => {
  it('dims timestamps and masks secrets in container logs', () => {
    const text = '2026-11-29T09:00:01.000000000Z Using DB_PASSWORD=hunter2\nplain line'
    const pieces = logPieces(text, splitTimestamp)
    expect(pieces[0]).toEqual({ text: '2026-11-29T09:00:01.000000000Z ', kind: 'prefix' })
    expect(pieces.find((p) => p.kind === 'secret')?.text).toBe('hunter2')
    expect(pieces.map((p) => p.text).join('')).toBe(text)
  })

  it('finds secret-looking variable names', () => {
    for (const n of ['DB_PASSWORD', 'api_key', 'GITHUB_TOKEN', 'MY_SECRET_X']) expect(isSecretName(n), n).toBe(true)
    for (const n of ['TZ', 'PATH', 'PUID']) expect(isSecretName(n), n).toBe(false)
  })

  it('labels port ranges', () => {
    expect(portLabel({ published: 7000, target: 7000, protocol: 'tcp', addresses: [], count: 3 })).toBe('7000-7002→7000-7002/tcp')
    expect(portLabel({ published: 0, target: 9000, protocol: 'udp', addresses: [], count: 2 })).toBe('9000-9001/udp')
    expect(portLabel({ published: 8080, target: 80, protocol: 'tcp', addresses: [] })).toBe('8080→80/tcp')
  })
})

describe('pickStats', () => {
  type Source = { data: string | null; status: ConnectionStatus }
  const cached: Source = { data: 'cached', status: 'ok' }
  const loading: Source = { data: null, status: 'loading' }

  it('uses the cached poller while live is off', () => {
    expect(pickStats<Source>(false, cached, { data: 'live', status: 'ok' })).toBe(cached)
  })

  it('uses live values once they arrive', () => {
    const fresh: Source = { data: 'live', status: 'ok' }
    expect(pickStats(true, cached, fresh)).toBe(fresh)
  })

  it('keeps the cached values until the first live response', () => {
    expect(pickStats(true, cached, loading)).toEqual({ data: 'cached', status: 'ok' })
    expect(pickStats<Source>(true, { data: null, status: 'loading' }, loading)).toEqual(loading)
  })

  it('reports a failed live request over the cached values', () => {
    expect(pickStats<Source>(true, cached, { data: null, status: 'disconnected' })).toEqual({
      data: 'cached',
      status: 'disconnected',
    })
  })
})
