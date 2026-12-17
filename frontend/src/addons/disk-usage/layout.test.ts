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
})
