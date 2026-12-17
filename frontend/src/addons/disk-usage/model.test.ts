import { describe, expect, it } from 'vitest'
import type { DiskUsageRecord } from '../../api/types.gen'
import { DEFAULT_FOLDER_SORT, ancestorsIn, baseFor, blocksScan, comparable, crumbsIn, deltaText, folderSortFor, isLatest, keepLatest, nextFolderSort, placeLabel, scanFor, scanPercent, scopeOf, whenText } from './model'

const NOW = new Date(2026, 11, 17, 15, 0)

const rec = (id: string, day: number, more: Partial<DiskUsageRecord> = {}): DiskUsageRecord => ({
  id,
  target: '/srv/disk',
  name: '데이터',
  kind: 'disk',
  mode: 'full',
  user: 'alex',
  state: 'done',
  at: new Date(2026, 11, day).getTime(),
  seconds: 10,
  size: 100,
  files: 10,
  dirs: 2,
  unreadable: 0,
  stored: 5,
  ...more,
})

describe('기록 고르기', () => {
  const list = [rec('d', 17), rec('c', 12, { state: 'stopped' }), rec('own', 10, { mode: 'own' }), rec('b', 9), rec('a', 1)]

  it('같은 방식으로 끝까지 마친 기록만 비교한다', () => {
    expect(comparable(list, list[0]).map((r) => r.id)).toEqual(['b', 'a'])
    expect(comparable(list, list[1])).toEqual([])
    expect(comparable([list[2], rec('other', 3, { mode: 'own', user: 'mina' })], list[2])).toEqual([])
  })

  it('처음에는 바로 앞의 기록을 고르고 뒤의 기록은 고르지 않는다', () => {
    expect(baseFor(list, list[0])?.id).toBe('b')
    expect(baseFor(list, list[4])).toBeNull()
  })

  it('고른 기록을 지우면 그 앞, 없으면 뒤의 기록으로 바꾼다', () => {
    const wanted = { id: 'b', at: list[3].at }
    expect(baseFor(list, list[0], wanted)?.id).toBe('b')
    expect(baseFor(
      list.filter((r) => r.id !== 'b'),
      list[0],
      wanted,
    )?.id).toBe('a')
    const gone = { id: 'x', at: new Date(2026, 10, 1).getTime() }
    expect(baseFor(list, list[0], gone)?.id).toBe('a')
  })

  it('방식마다 끝까지 마친 가장 최근 기록만 고칠 수 있다', () => {
    expect(list.filter((r) => isLatest(list, r)).map((r) => r.id)).toEqual(['d', 'own'])
  })

  it('최신만 남길 때 열 수 없거나 끝내지 못한 기록은 남기지 않는다', () => {
    const got = keepLatest([rec('hidden', 20, { hidden: true }), rec('half', 18, { state: 'stopped' }), ...list])
    expect(got?.keep.id).toBe('d')
    expect(got?.remove).toEqual(['hidden', 'half', 'c', 'own', 'b', 'a'])
    expect(keepLatest([rec('d', 17)])).toBeNull()
    expect(keepLatest([rec('x', 1, { state: 'stopped' }), rec('y', 1, { state: 'interrupted' })])).toBeNull()
  })

  it('공유 폴더는 디스크의 기록에서 그 폴더부터 본다', () => {
    const share = { path: '/srv/disk/media', name: 'media', kind: 'share', full: true, own: true } as const
    expect(scopeOf(share, list[0])).toBe('/srv/disk/media')
    expect(scopeOf({ ...share, path: '/srv/other' }, list[0])).toBe('/srv/disk')
  })
})

describe('경로', () => {
  it('대상부터 폴더까지의 단계를 만든다', () => {
    expect(crumbsIn('/srv/disk', '데이터', '/srv/disk/a/b')).toEqual([
      { name: '데이터', path: '/srv/disk' },
      { name: 'a', path: '/srv/disk/a' },
      { name: 'b', path: '/srv/disk/a/b' },
    ])
    expect(crumbsIn('/', '시스템', '/var/lib').map((c) => c.path)).toEqual(['/', '/var', '/var/lib'])
    expect(crumbsIn('/srv/disk', '데이터', '/srv/disk2')).toHaveLength(1)
  })

  it('파일의 위치는 대상 이름을 빼고, 대상 바로 아래면 대상 이름이다', () => {
    expect(placeLabel('/srv/disk', '데이터', '/srv/disk/a/b')).toBe('a / b')
    expect(placeLabel('/srv/disk', '데이터', '/srv/disk')).toBe('데이터')
  })

  it('항목을 보이려면 펼칠 폴더를 고른다', () => {
    expect(ancestorsIn('/srv/disk', '/srv/disk/a/b/c')).toEqual(['/srv/disk', '/srv/disk/a', '/srv/disk/a/b'])
    expect(ancestorsIn('/srv/disk', '/srv/disk')).toEqual([])
  })

  it('폴더 표의 정렬은 열마다 처음 방향이 있고, 다시 누르면 뒤집는다', () => {
    expect(nextFolderSort(DEFAULT_FOLDER_SORT, 'name')).toEqual({ key: 'name', dir: 'asc' })
    expect(nextFolderSort({ key: 'name', dir: 'asc' }, 'name')).toEqual({ key: 'name', dir: 'desc' })
    expect(nextFolderSort({ key: 'name', dir: 'asc' }, 'files')).toEqual({ key: 'files', dir: 'desc' })
  })

  it('비교할 기록이 없으면 증가량순 대신 크기순으로 보인다', () => {
    const sort = { key: 'delta', dir: 'asc' } as const
    expect(folderSortFor(sort, true)).toBe(sort)
    expect(folderSortFor(sort, false)).toEqual(DEFAULT_FOLDER_SORT)
  })
})

describe('표기', () => {
  it('스캔한 시각은 오늘, 어제, 올해, 지난해로 나눈다', () => {
    expect(whenText(new Date(2026, 11, 17, 14, 20).getTime(), 'ko', NOW)).toMatch(/^오늘 .*2:20$/)
    expect(whenText(new Date(2026, 11, 16, 23, 59).getTime(), 'ko', NOW)).toMatch(/^어제 /)
    expect(whenText(new Date(2026, 10, 30, 9, 12).getTime(), 'ko', NOW)).toMatch(/^11월 30일 .*9:12$/)
    expect(whenText(new Date(2026, 10, 30, 9, 12).getTime(), 'ko', NOW, false)).toBe('11월 30일')
    expect(whenText(new Date(2025, 7, 3, 19, 27).getTime(), 'ko', NOW)).toBe('2025년 8월 3일')
    expect(whenText(new Date(2026, 11, 18, 1).getTime(), 'ko', NOW)).toMatch(/^12월 18일/)
  })

  it('증가량에 부호를 붙인다', () => {
    expect(deltaText(1024 ** 3, 'ko')).toBe('+1.0 GiB')
    expect(deltaText(-(1024 ** 3), 'ko')).toBe('−1.0 GiB')
    expect(deltaText(0, 'ko')).toBe('0')
  })

  it('진행률은 끝나기 전에 100이 되지 않는다', () => {
    expect(scanPercent({ size: 50, used: 200 })).toBe(25)
    expect(scanPercent({ size: 300, used: 200 })).toBe(99)
    expect(scanPercent({ size: 300 })).toBeNull()
  })
})

describe('scanFor', () => {
  const scan = (target: string, mine: boolean, mode: 'full' | 'own') => ({ target, mine, mode })

  it('내 스캔, 전체 스캔, 다른 사용자의 스캔 순으로 고른다', () => {
    const other = scan('/srv/a', false, 'own')
    const full = scan('/srv/a', false, 'full')
    const mine = scan('/srv/a', true, 'own')
    expect(scanFor([other, full, mine], '/srv/a')).toBe(mine)
    expect(scanFor([other, full], '/srv/a')).toBe(full)
    expect(scanFor([other], '/srv/a')).toBe(other)
    expect(scanFor([other], '/srv/b')).toBeUndefined()
  })

  it('다른 사용자가 자기 권한으로 하는 스캔은 새 스캔을 막지 않는다', () => {
    expect(blocksScan(scan('/srv/a', false, 'own'))).toBe(false)
    expect(blocksScan(scan('/srv/a', false, 'full'))).toBe(true)
    expect(blocksScan(scan('/srv/a', true, 'own'))).toBe(true)
  })
})
