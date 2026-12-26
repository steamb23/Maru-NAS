import { describe, expect, it } from 'vitest'
import type { FileItem, TrashVolume } from '../api/types.gen'
import { byParent, entriesDrop, entriesIn, topmost, without } from './entries'
import { TRASH } from './paths'

const at = (path: string) => ({ path })
const vol = (top: string): TrashVolume => ({ top, kind: 'own' }) as TrashVolume

describe('작업 항목', () => {
  it('없어졌거나 이름이 UTF-8이 아닌 항목은 뺀다', () => {
    const items: FileItem[] = [
      { name: 'a', type: 'file', state: 'ok' },
      { name: 'b', type: 'file', state: 'gone' },
      { name: 'c', type: 'file', state: 'pending', badName: true },
      { name: 'd', type: 'dir', state: 'pending' },
    ]
    expect(entriesIn('/d', items)).toEqual([
      { path: '/d/a', name: 'a', type: 'file', label: 'a' },
      { path: '/d/d', name: 'd', type: 'dir', label: 'd' },
    ])
  })

  it('든 폴더별로 나눈다', () => {
    expect([...byParent([at('/d/a'), at('/e/b'), at('/d/c')])]).toEqual([
      ['/d', [at('/d/a'), at('/d/c')]],
      ['/e', [at('/e/b')]],
    ])
  })

  it('함께 고른 폴더 안의 항목은 뺀다', () => {
    const got = topmost([at('/d/x/deep/1'), at('/d/x'), at('/d/xy'), at('/d/x/2'), at('/e')])
    expect(got.map((i) => i.path)).toEqual(['/d/x', '/d/xy', '/e'])
  })

  it('없어진 경로와 그 아래를 빼고, 뺄 것이 없으면 같은 배열이다', () => {
    const items = [at('/d/x'), at('/d/x/1'), at('/d/xy')]
    expect(without(items, new Set(['/d/x']))).toEqual([at('/d/xy')])
    expect(without(items, new Set())).toBe(items)
    expect(without(items, new Set(['/d/z', '/d/x/1/2']))).toBe(items)
  })
})

describe('여러 폴더의 항목을 놓을 때 할 일', () => {
  const vols = [vol('/home/u'), vol('/srv/d1')]
  const yes = () => true

  it('같은 디스크면 옮기고 다른 디스크면 복사하며, 섞이면 mixed다', () => {
    expect(entriesDrop(vols, ['/srv/d1/a', '/srv/d1/b'], '/srv/d1/c', yes)).toBe('move')
    expect(entriesDrop(vols, ['/srv/d1/a', '/srv/d1/b'], '/home/u', yes)).toBe('copy')
    expect(entriesDrop(vols, ['/srv/d1/a', '/home/u/x'], '/srv/d1/c', yes)).toBe('mixed')
    expect(entriesDrop(vols, ['/srv/d1/a', '/home/u/x'], TRASH, yes)).toBe('trash')
  })

  it('이미 그 폴더에 있는 항목은 보지 않는다', () => {
    expect(entriesDrop(vols, ['/srv/d1/c'], '/srv/d1/c', yes)).toBeNull()
    expect(entriesDrop(vols, ['/srv/d1/c', '/srv/d1/a'], '/srv/d1/c', yes)).toBe('move')
  })

  it('쓸 수 없는 폴더가 있으면 옮기거나 휴지통에 넣을 수 없고 복사만 된다', () => {
    const only = (dir: string) => dir !== '/srv/d1/ro'
    expect(entriesDrop(vols, ['/srv/d1/a', '/srv/d1/ro'], '/srv/d1/c', only)).toBeNull()
    expect(entriesDrop(vols, ['/srv/d1/a', '/srv/d1/ro'], TRASH, only)).toBeNull()
    expect(entriesDrop(vols, ['/srv/d1/a', '/srv/d1/ro'], '/home/u', only)).toBe('copy')
  })
})
