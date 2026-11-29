// 컨테이너 보기(시안 K1)의 계산: 상태 표시, 조작할 수 있는지, 찾기·거르기·정렬, CPU·메모리, 정리 결과, 상세 정보의 비밀 값.
// DOM에 의존하지 않아 node 환경에서 테스트한다.
import type { ComposeContainerInfo, ComposeContainerStats } from '../../api/types.gen'
import type { ConnectionStatus } from '../common/sharedPoll'

// CONTAINER_COMMANDS는 컨테이너 하나에 실행하는 조작과 그 docker 명령이다. 백엔드 container-manager의 표
// (containers.go의 containerCommands)와 같은 이름이어야 한다. 명령은 단추의 title로 보인다.
export const CONTAINER_COMMANDS = {
  'container-start': 'start',
  'container-stop': 'stop',
  'container-restart': 'restart',
  'container-pause': 'pause',
  'container-unpause': 'unpause',
  'container-remove': 'rm',
} as const

export type ContainerCommand = keyof typeof CONTAINER_COMMANDS

type Info = Pick<ComposeContainerInfo, 'state'>
type State = ComposeContainerInfo['state']

// isUp은 컨테이너가 떠 있는지다(실행 중, 다시 시작하는 중, 일시 정지). 거르기의 "실행 중"과 정지할 수 있는지에 쓴다.
export function isUp(c: Info): boolean {
  return c.state === 'running' || c.state === 'restarting' || c.state === 'paused'
}

// 조작마다 할 수 있는 상태. docker가 거절하는 상태(일시 정지한 컨테이너 시작, 실행 중인 컨테이너 삭제)는 단추를 막는다.
const ALLOWED: Record<ContainerCommand, readonly State[]> = {
  'container-start': ['exited', 'created', 'dead'],
  'container-stop': ['running', 'restarting', 'paused'],
  'container-restart': ['running', 'restarting', 'exited', 'created'],
  'container-pause': ['running'],
  'container-unpause': ['paused'],
  'container-remove': ['exited', 'created', 'dead'],
}

export function commandEnabled(cmd: ContainerCommand, c: Info): boolean {
  return ALLOWED[cmd].includes(c.state)
}

// applicable은 고른 컨테이너 중 그 조작을 할 수 있는 것이다. 여럿을 골랐을 때 할 수 있는 것에만 실행한다.
export function applicable<T extends Info>(cmd: ContainerCommand, list: readonly T[]): T[] {
  return list.filter((c) => commandEnabled(cmd, c))
}

// reachedAfter는 조작이 성공한 뒤 목록에서 볼 상태에 이르렀는지다. 이 상태가 보이면 행의 진행 표시를 푼다(remove는 목록에서 사라짐).
export function reachedAfter(cmd: ContainerCommand, c: Info | undefined): boolean {
  if (!c) return true
  switch (cmd) {
    case 'container-start':
    case 'container-restart':
    case 'container-unpause':
      return c.state === 'running' || c.state === 'restarting'
    case 'container-stop':
      return !isUp(c)
    case 'container-pause':
      return c.state === 'paused'
    case 'container-remove':
      return false
  }
}

// exitCode는 STATUS 문구의 종료 코드다(Exited (137) 2 hours ago → 137). 없으면 null이다.
export function exitCode(status: string): number | null {
  const m = /^Exited \((-?\d+)\)/.exec(status.trim())
  return m ? Number(m[1]) : null
}

// BadgeKind는 상태 칸의 문구 종류다(containerManager.containers.state.<kind>).
export type BadgeKind =
  | 'running'
  | 'healthy'
  | 'unhealthy'
  | 'starting'
  | 'restarting'
  | 'paused'
  | 'exited'
  | 'created'
  | 'dead'
  | 'removing'
  | 'unknown'

export interface ContainerBadge {
  kind: BadgeKind
  // 점의 색(.status-dot). none이면 점이 없다.
  level: 'ok' | 'warn' | 'crit' | 'idle' | 'none'
}

// containerBadge는 상태 칸이다. 실행 중이면 건강 검사 결과를 함께 보이고, 정지됐으면 0이 아닌 종료 코드를 주의로 칠한다.
export function containerBadge(c: Pick<ComposeContainerInfo, 'state' | 'health' | 'status'>): ContainerBadge {
  switch (c.state) {
    case 'running':
      if (c.health === 'healthy') return { kind: 'healthy', level: 'ok' }
      if (c.health === 'unhealthy') return { kind: 'unhealthy', level: 'crit' }
      if (c.health === 'starting') return { kind: 'starting', level: 'warn' }
      return { kind: 'running', level: 'ok' }
    case 'restarting':
      return { kind: 'restarting', level: 'warn' }
    case 'paused':
      return { kind: 'paused', level: 'idle' }
    case 'exited': {
      const code = exitCode(c.status)
      return { kind: 'exited', level: code !== null && code !== 0 ? 'warn' : 'idle' }
    }
    case 'created':
      return { kind: 'created', level: 'idle' }
    case 'dead':
      return { kind: 'dead', level: 'crit' }
    case 'removing':
      return { kind: 'removing', level: 'idle' }
    default:
      return { kind: 'unknown', level: 'none' }
  }
}

// StateFilter는 상태로 거르기다.
export type StateFilter = 'all' | 'running' | 'stopped'

export function matchFilter(c: Info, filter: StateFilter): boolean {
  if (filter === 'all') return true
  return filter === 'running' ? isUp(c) : !isUp(c)
}

// matchContainer는 찾기 칸의 낱말이 이름·이미지·프로젝트·서비스 중 하나에 들어 있는지다(대소문자 무시).
export function matchContainer(c: Pick<ComposeContainerInfo, 'name' | 'image' | 'project' | 'service'>, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return [c.name, c.image, c.project ?? '', c.service ?? ''].some((f) => f.toLowerCase().includes(q))
}

// StatsMap은 컨테이너 이름 → CPU·메모리다. 실행 중인 컨테이너만 있다.
export type StatsMap = ReadonlyMap<string, ComposeContainerStats>

export function statsMap(stats: readonly ComposeContainerStats[] | undefined): StatsMap {
  return new Map((stats ?? []).map((s) => [s.name, s]))
}

// StatsSource는 CPU·메모리를 받는 폴러 하나의 상태다(usePolledData의 결과).
export interface StatsSource {
  data: unknown
  status: ConnectionStatus
}

// pickStats는 CPU·메모리를 보일 폴러를 고른다. 실시간(live)이면 실시간 폴러이고, 그 첫 값이 오기 전에는 OMV가 캐시한
// 값을 대신 보인다(켜는 순간 칸이 비지 않게). 실시간 요청이 실패하면 실패를 알린다.
export function pickStats<P extends StatsSource>(live: boolean, cached: P, fresh: P): P {
  if (!live) return cached
  if (fresh.data !== null || cached.data === null) return fresh
  return { ...fresh, data: cached.data, status: fresh.status === 'loading' ? cached.status : fresh.status }
}

// ContainerSortKey는 표에서 정렬할 수 있는 열이다.
export type ContainerSortKey = 'name' | 'state' | 'image' | 'cpu' | 'memory' | 'ports'
export type SortDir = 'asc' | 'desc'

export interface ContainerSort {
  key: ContainerSortKey
  dir: SortDir
}

// DEFAULT_CONTAINER_SORT는 페이지를 열 때의 정렬이다. 떠 있는 컨테이너가 위에 온다.
export const DEFAULT_CONTAINER_SORT: ContainerSort = { key: 'state', dir: 'asc' }

// nextContainerSort는 열 머리글을 눌렀을 때의 정렬이다. 같은 열이면 방향을 바꾸고, 다른 열이면 그 열의 기본 방향이다
// (CPU·메모리는 큰 것부터, 나머지는 오름차순).
export function nextContainerSort(cur: ContainerSort, key: ContainerSortKey): ContainerSort {
  if (cur.key === key) return { key, dir: cur.dir === 'asc' ? 'desc' : 'asc' }
  return { key, dir: key === 'cpu' || key === 'memory' ? 'desc' : 'asc' }
}

// STATE_RANK는 상태 정렬의 순위다. 실행 중, 다시 시작하는 중, 일시 정지, 정지, 만들어짐 순이다.
const STATE_RANK: Record<State, number> = {
  running: 0,
  restarting: 1,
  paused: 2,
  exited: 3,
  created: 4,
  dead: 5,
  removing: 6,
  unknown: 7,
}

// sortContainers는 sort로 정렬한 새 목록이다. 방향은 기준 값에만 적용하고 같으면 언제나 이름 오름차순이다(다시 받아도
// 같은 값의 행이 자리를 바꾸지 않게). 값이 없는 행(정지돼 CPU·메모리가 없음, 포트 없음)은 방향과 무관하게 뒤에 둔다.
export function sortContainers<T extends ComposeContainerInfo>(
  list: readonly T[],
  sort: ContainerSort,
  compare: (a: string, b: string) => number,
  stats: StatsMap,
): T[] {
  const sign = sort.dir === 'asc' ? 1 : -1
  const value = (c: T): string | number | null => {
    switch (sort.key) {
      case 'name':
        return c.name
      case 'state':
        return STATE_RANK[c.state] ?? STATE_RANK.unknown
      case 'image':
        return c.image || null
      case 'cpu':
        return stats.get(c.name)?.cpu ?? null
      case 'memory':
        return stats.get(c.name)?.memoryUsed ?? null
      case 'ports': {
        const p = c.ports[0]
        return p ? (p.published > 0 ? p.published : p.target) : null
      }
    }
  }
  const raw = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0)
  const byName = (a: T, b: T) => compare(a.name, b.name) || raw(a.name, b.name)
  const keyed = list.map((c) => ({ c, v: value(c) }))
  keyed.sort((a, b) => {
    if (sort.key === 'name') return sign * byName(a.c, b.c)
    if (a.v === null || b.v === null) {
      if (a.v !== b.v) return a.v === null ? 1 : -1
    } else {
      const d = typeof a.v === 'number' && typeof b.v === 'number' ? a.v - b.v : compare(String(a.v), String(b.v))
      if (d !== 0) return sign * d
    }
    return byName(a.c, b.c)
  })
  return keyed.map((x) => x.c)
}

// countUp은 떠 있는 컨테이너 수다(머리글의 요약).
export function countUp(list: readonly Info[]): number {
  return list.filter(isUp).length
}

// PruneResult는 정지된 컨테이너 모두 지우기(docker container prune)의 결과 요약이다.
export interface PruneResult {
  // 지운 컨테이너 수
  count: number
  // 되찾은 공간(docker가 쓴 문구 그대로, 예: 12.3MB). 없으면 null이다.
  reclaimed: string | null
}

// pruneResult는 docker container prune 출력에서 지운 컨테이너 id 줄과 되찾은 공간을 읽는다.
export function pruneResult(output: string): PruneResult {
  let count = 0
  let reclaimed: string | null = null
  for (const line of output.split('\n')) {
    const s = line.trim()
    if (/^[0-9a-f]{12,64}$/.test(s)) count++
    const m = /^Total reclaimed space:\s*(\S+)/.exec(s)
    if (m) reclaimed = m[1]
  }
  return { count, reclaimed }
}

// SECRET_NAME은 비밀번호처럼 보이는 환경 변수 이름이다(projects.ts의 maskSecrets와 같은 낱말).
const SECRET_NAME = /PASSWORD|PASSWD|SECRET|TOKEN|API_?KEY|PRIVATE_?KEY|ACCESS_?KEY/i

// isSecretName은 상세 정보의 환경 변수 표에서 값을 가릴 이름인지다. 화면에서만 가린다.
export function isSecretName(name: string): boolean {
  return SECRET_NAME.test(name)
}

// splitTimestamp는 docker logs --timestamps 한 줄을 시각과 내용으로 나눈다. 시각이 없으면 prefix가 빈다.
export function splitTimestamp(line: string): { prefix: string; rest: string } {
  const m = /^(\d{4}-\d{2}-\d{2}T[0-9:.]+(?:Z|[+-]\d{2}:\d{2}) )/.exec(line)
  return m ? { prefix: m[1], rest: line.slice(m[1].length) } : { prefix: '', rest: line }
}
