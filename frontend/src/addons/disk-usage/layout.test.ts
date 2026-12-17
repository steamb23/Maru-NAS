import { describe, expect, it } from 'vitest'
import type { DiskUsageNode } from '../../api/types.gen'
import { arcsOf, tilesOf } from './layout'

const dir = (name: string, size: number, children?: DiskUsageNode[]): DiskUsageNode => ({ name, path: `/d/${name}`, type: 'dir', size, children })

const root: DiskUsageNode = dir('', 1000, [
  dir('media', 600, [dir('movies', 400, [dir('sf', 400)]), dir('music', 200)]),
  dir('backup', 300),
  { name: '', type: 'small', size: 60 },
  { name: '', type: 'rest', size: 40 },
])

describe('tilesOf', () => {
  it('맨 위 단계의 넓이가 크기에 비례하고 하위는 폴더 안에 놓인다', () => {
    const tiles = tilesOf(root, 400, 500)
    const at = (name: string) => tiles.find((t) => t.node.name === name)!
    const [media, backup, movies] = [at('media'), at('backup'), at('movies')]
    expect((media.width * media.height) / (backup.width * backup.height)).toBeGreaterThan(1.8)
    expect((media.width * media.height) / (backup.width * backup.height)).toBeLessThan(2.2)
    expect(media.group).toBe(true)
    expect(movies.x).toBeGreaterThanOrEqual(media.x)
    expect(movies.y).toBeGreaterThan(media.y)
    expect(movies.x + movies.width).toBeLessThanOrEqual(media.x + media.width)
    // 세 번째 단계는 그리지 않는다.
    expect(tiles.some((t) => t.node.name === 'sf')).toBe(false)
  })

  it('하위는 맨 위 폴더의 색을 물려받고 묶음은 회색이다', () => {
    const tiles = tilesOf(root, 400, 500)
    expect(tiles.filter((t) => ['media', 'movies', 'music'].includes(t.node.name)).map((t) => t.hue)).toEqual([1, 1, 1])
    expect(tiles.find((t) => t.node.type === 'small')?.hue).toBe(0)
  })

  it('좁으면 폴더를 칸 하나로 그리고, 크기가 없으면 비운다', () => {
    expect(tilesOf(root, 80, 50).some((t) => t.group)).toBe(false)
    expect(tilesOf(root, 0, 500)).toEqual([])
    expect(tilesOf(dir('', 0), 400, 400)).toEqual([])
  })
})

describe('arcsOf', () => {
  it('세 단계를 그리고 하위도 같은 색이다', () => {
    const arcs = arcsOf(root, 340)
    expect(arcs.find((a) => a.node.name === 'sf')).toMatchObject({ depth: 3, hue: 1 })
    expect(arcs.find((a) => a.node.name === 'backup')).toMatchObject({ depth: 1, hue: 2 })
    expect(arcs.every((a) => a.d.startsWith('M') && !a.d.includes('NaN'))).toBe(true)
  })

  it('하나뿐인 폴더는 온전한 고리다', () => {
    const [only] = arcsOf(dir('', 10, [dir('all', 10)]), 340)
    expect(only.d.match(/Z/g)).toHaveLength(2)
  })

  // 큰 폴더 하나와 비슷한 크기의 작은 파일 여럿
  const files = (count: number, size: number): DiskUsageNode[] =>
    Array.from({ length: count }, (_, i) => ({ name: `clip-${i}.mp4`, path: `/d/clip-${i}.mp4`, type: 'file', size }))
  const tops = (arcs: ReturnType<typeof arcsOf>) => arcs.filter((a) => a.depth === 1)

  it('작은 항목은 버리지 않고 나머지로 묶어 크기의 합을 지킨다', () => {
    const many = dir('', 1000, [dir('big', 350, files(88, 350 / 88)), ...files(200, 3), { name: '', type: 'rest', size: 50 }])
    const arcs = arcsOf(many, 340)
    expect(tops(arcs).map((a) => [a.node.type, a.node.size, a.hue])).toEqual([
      ['dir', 350, 1],
      ['rest', 650, 0],
    ])
    expect(tops(arcs)[1].folded).toHaveLength(200)
    // 안의 항목이 모두 작은 폴더는 바깥 고리를 두지 않는다.
    expect(arcs).toHaveLength(2)
  })

  it('하위 단계의 나머지도 폴더를 채우고 같은 색이다', () => {
    const nested = dir('', 1000, [dir('big', 1000, [dir('sub', 600), ...files(100, 4)])])
    expect(arcsOf(nested, 340).filter((a) => a.depth === 2).map((a) => [a.node.type, a.node.size, a.hue])).toEqual([
      ['dir', 600, 1],
      ['rest', 400, 1],
    ])
  })

  it('모두 작으면 큰 것 몇 개를 남기고 묶는다', () => {
    const arcs = arcsOf(dir('', 1000, files(100, 10)), 340)
    expect(arcs.map((a) => a.hue)).toEqual([1, 2, 3, 4, 5, 0])
    expect(arcs.reduce((sum, a) => sum + a.node.size, 0)).toBe(1000)
  })

  it('혼자 작은 항목은 묶지 않는다', () => {
    const arcs = arcsOf(dir('', 1000, [dir('a', 990), ...files(1, 10)]), 340)
    expect(arcs.map((a) => a.node.type)).toEqual(['dir', 'file'])
  })
})
