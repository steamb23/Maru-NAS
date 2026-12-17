// 트리맵과 원형 그래프의 배치 계산(d3-hierarchy). 그리기는 Charts.tsx가 한다. DOM에 의존하지 않아 node 환경에서 테스트한다.
import { type HierarchyRectangularNode, hierarchy, partition, treemap } from 'd3-hierarchy'
import type { DiskUsageNode } from '../../api/types.gen'
import { type Hue, hueOf } from './model'

interface Plain {
  node: DiskUsageNode
  hue: Hue
  // key는 같은 이름(묶음)끼리 겹치지 않는 자리 번호다.
  key: string
  children?: Plain[]
}

// plain은 depth 단계까지만 남기고 맨 위 폴더마다 색을 준다. 그 아래는 같은 색을 물려받는다.
function plain(node: DiskUsageNode, depth: number, hue: Hue, key: string): Plain {
  if (depth === 0 || !node.children?.length) return { node, hue, key }
  let named = 0
  return {
    node,
    hue,
    key,
    children: node.children.map((c, i) => {
      const own = key === '' ? (c.type === 'dir' || c.type === 'file' ? hueOf(named++) : 0) : hue
      return plain(c, depth - 1, own, `${key}/${i}`)
    }),
  }
}

// sized는 하위 항목의 크기로 상위 항목의 크기를 정한다(d3는 잎의 값을 더한다).
const sized = (root: Plain) => hierarchy(root, (d) => d.children).sum((d) => (d.children ? 0 : Math.max(0, d.node.size)))

export interface Tile {
  key: string
  node: DiskUsageNode
  hue: Hue
  x: number
  y: number
  width: number
  height: number
  // group이면 하위 칸을 담은 폴더다(이름을 위 줄에 쓴다).
  group: boolean
}

const GAP = 2
const PAD = 4
// GROUP_HEAD는 하위 칸을 담은 폴더의 이름 줄 높이다.
const GROUP_HEAD = 23
// 하위 칸을 그릴 최소 크기. 이보다 작은 폴더는 칸 하나로 그린다.
const GROUP_MIN_WIDTH = 72
const GROUP_MIN_HEIGHT = 60
// 이보다 얇은 칸은 그리지 않는다.
const MIN_SIDE = 3

// tilesOf는 트리맵의 칸이다(두 단계). 먼저 맨 위 단계만 놓아 크기를 재고, 작은 폴더의 하위를 뺀 뒤 다시 놓는다.
export function tilesOf(root: DiskUsageNode, width: number, height: number): Tile[] {
  if (width < 1 || height < 1 || !root.children?.length) return []
  const layout = (p: Plain) =>
    treemap<Plain>()
      .size([width, height])
      .round(true)
      .paddingInner(GAP)
      .paddingOuter((n) => (n.depth === 1 ? PAD : 0))
      .paddingTop((n) => (n.depth === 1 ? GROUP_HEAD : 0))(sized(p))
  const top = layout(plain(root, 1, 0, ''))
  const big = new Set((top.children ?? []).filter((n) => n.x1 - n.x0 >= GROUP_MIN_WIDTH && n.y1 - n.y0 >= GROUP_MIN_HEIGHT).map((n) => n.data.key))
  const two = plain(root, 2, 0, '')
  for (const c of two.children ?? []) if (!big.has(c.key)) delete c.children
  return layout(two)
    .descendants()
    .filter((n) => n.depth > 0 && n.x1 - n.x0 >= MIN_SIDE && n.y1 - n.y0 >= MIN_SIDE)
    .map((n) => ({
      key: n.data.key,
      node: n.data.node,
      hue: n.data.hue,
      x: n.x0,
      y: n.y0,
      width: n.x1 - n.x0,
      height: n.y1 - n.y0,
      group: Boolean(n.children),
    }))
}

export interface Arc {
  key: string
  node: DiskUsageNode
  hue: Hue
  depth: 1 | 2 | 3
  d: string
}

// 고리의 안쪽·바깥쪽 반지름(전체 반지름에 대한 비율). 안쪽 고리가 맨 위 단계다.
const RINGS = [
  [0.39, 0.61],
  [0.62, 0.82],
  [0.83, 0.99],
] as const
// 바깥쪽 길이(px)가 이보다 짧은 호는 그리지 않는다. 간격보다 조금 길어야 호로 보인다.
const MIN_ARC = 4
// 이웃한 호 사이의 간격(px)
const ARC_GAP = 2

const f = (n: number) => Number(n.toFixed(2))

// arcPath는 두 반지름 사이의 호다. 각도는 위쪽에서 시계 방향이고, 이웃과의 간격은 반지름마다 같은 길이로 둔다.
function arcPath(c: number, r0: number, r1: number, a0: number, a1: number): string {
  const full = a1 - a0 >= Math.PI * 2 - 1e-6
  const at = (r: number, a: number) => `${f(c + r * Math.sin(a))} ${f(c - r * Math.cos(a))}`
  if (full) {
    const ring = (r: number, sweep: 0 | 1) => `M${at(r, 0)}A${f(r)} ${f(r)} 0 1 ${sweep} ${at(r, Math.PI)}A${f(r)} ${f(r)} 0 1 ${sweep} ${at(r, 0)}Z`
    return ring(r1, 1) + ring(r0, 0)
  }
  const pad = (r: number) => Math.min(ARC_GAP / 2 / r, (a1 - a0) / 2)
  const large = (p: number) => (a1 - a0 - 2 * p > Math.PI ? 1 : 0)
  const [p0, p1] = [pad(r0), pad(r1)]
  return `M${at(r1, a0 + p1)}A${f(r1)} ${f(r1)} 0 ${large(p1)} 1 ${at(r1, a1 - p1)}L${at(r0, a1 - p0)}A${f(r0)} ${f(r0)} 0 ${large(p0)} 0 ${at(r0, a0 + p0)}Z`
}

// arcsOf는 원형 그래프의 호다(세 단계). size는 정사각형의 한 변이다.
export function arcsOf(root: DiskUsageNode, size: number): Arc[] {
  if (!root.children?.length) return []
  const laid: HierarchyRectangularNode<Plain> = partition<Plain>().size([Math.PI * 2, 1])(sized(plain(root, RINGS.length, 0, '')))
  const c = size / 2
  return laid
    .descendants()
    .filter((n) => n.depth > 0 && (n.x1 - n.x0) * RINGS[n.depth - 1][1] * c >= MIN_ARC)
    .map((n) => {
      const depth = n.depth as Arc['depth']
      const [r0, r1] = RINGS[depth - 1]
      return { key: n.data.key, node: n.data.node, hue: n.data.hue, depth, d: arcPath(c, r0 * c, r1 * c, n.x0, n.x1) }
    })
}
