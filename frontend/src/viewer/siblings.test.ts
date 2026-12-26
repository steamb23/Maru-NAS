import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FileItem } from '../api/types.gen'

const api = vi.hoisted(() => ({
  openListing: vi.fn(),
  findInListing: vi.fn(),
  fetchListingRange: vi.fn(),
  prepareListing: vi.fn(),
}))
vi.mock('../api/client', async (load) => ({ ...(await load<typeof import('../api/client')>()), ...api }))

const { ApiError } = await import('../api/client')
const { NAME_ORDER, NO_SIBLINGS, findSiblings, stepOfKey } = await import('./siblings')

type Entry = Pick<FileItem, 'name' | 'type' | 'linkType'>
const file = (name: string): Entry => ({ name, type: 'file' })
const dir = (name: string): Entry => ({ name, type: 'dir' })

// serve는 폴더 하나의 목록을 흉내 낸다. 이름만 받으면 링크 대상의 종류를 모른다(pending).
function serve(entries: readonly Entry[]) {
  api.openListing.mockResolvedValue({ id: 'l1' })
  api.findInListing.mockImplementation(async (_id: string, name: string) => entries.findIndex((e) => e.name === name))
  api.fetchListingRange.mockImplementation(async (_id: string, r: { offset: number; limit: number; namesOnly?: boolean }) => ({
    total: entries.length,
    offset: r.offset,
    items: entries
      .slice(r.offset, r.offset + r.limit)
      .map((e): FileItem => (r.namesOnly ? { name: e.name, type: e.type, state: 'pending' } : { ...e, state: 'ok' })),
  }))
}

const find = (name: string, rules = [] as { ext: string; viewer: string }[]) =>
  findSiblings(`/d/${name}`, NAME_ORDER, rules, new AbortController().signal)

beforeEach(() => {
  for (const f of Object.values(api)) f.mockReset()
})

describe('이전·다음 파일', () => {
  it('폴더와 미리볼 수 없는 파일을 건너뛴다', async () => {
    serve([dir('0.png'), file('a.jpg'), file('b.zip'), file('c.mp4'), file('d.heic'), file('e.txt')])
    expect(await find('c.mp4')).toEqual({
      prev: { path: '/d/a.jpg', name: 'a.jpg', kind: 'image' },
      next: { path: '/d/e.txt', name: 'e.txt', kind: 'text' },
    })
    expect((await find('a.jpg')).prev).toBeNull()
    expect((await find('e.txt')).next).toBeNull()
  })

  it('사용자가 정한 연결을 따른다', async () => {
    serve([file('a.jpg'), file('b.dat')])
    expect((await find('a.jpg')).next).toBeNull()
    expect((await find('a.jpg', [{ ext: 'dat', viewer: 'text' }])).next?.kind).toBe('text')
  })

  it('링크는 정보를 받아 파일로 가는 것만 연다', async () => {
    serve([file('a.jpg'), { name: 'b.jpg', type: 'symlink', linkType: 'dir' }, { name: 'c.jpg', type: 'symlink' }, { name: 'd.jpg', type: 'symlink', linkType: 'file' }])
    expect((await find('a.jpg')).next?.name).toBe('d.jpg')
  })

  it('큰 폴더에서는 이름만 여러 번 받아 멀리 있는 파일도 양쪽으로 찾는다', async () => {
    const zips = Array.from({ length: 450 }, (_, i) => file(`m${i}.zip`))
    serve([file('a.jpg'), ...zips, file('z.jpg')])
    expect((await find('a.jpg')).next?.name).toBe('z.jpg')
    expect((await find('z.jpg')).prev?.name).toBe('a.jpg')
    expect(api.fetchListingRange.mock.calls.every(([, r]) => r.namesOnly)).toBe(true)
  })

  it('지금 파일이 목록에 없으면 넘길 파일이 없다', async () => {
    serve([file('a.jpg')])
    expect(await find('gone.jpg')).toEqual(NO_SIBLINGS)
  })

  it('목록이 사라졌으면 다시 열고, 되풀이되면 그만둔다', async () => {
    serve([file('a.jpg'), file('b.jpg')])
    const expired = new ApiError(410, 'expired', 'listing_expired')
    api.findInListing.mockRejectedValueOnce(expired)
    expect((await find('a.jpg')).next?.name).toBe('b.jpg')
    expect(api.openListing).toHaveBeenCalledTimes(2)
    api.findInListing.mockRejectedValue(expired)
    await expect(find('a.jpg')).rejects.toBe(expired)
  })

  it('날짜·크기순의 정보가 모자라면 다 읽은 뒤 찾는다', async () => {
    serve([file('a.jpg'), file('b.jpg')])
    api.findInListing.mockRejectedValueOnce(new ApiError(409, 'pending', 'sort_pending'))
    api.prepareListing.mockResolvedValueOnce({ filled: 1, total: 2 }).mockResolvedValueOnce({ filled: 2, total: 2 })
    expect((await find('a.jpg')).next?.name).toBe('b.jpg')
    expect(api.prepareListing).toHaveBeenCalledTimes(2)
  })
})

describe('넘기는 키', () => {
  const key = (k: string, more = {}) => ({ key: k, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, defaultPrevented: false, ...more })

  it('←/→만 넘기고, 조합 키와 재생기의 키는 넘기지 않는다', () => {
    expect(stepOfKey(key('ArrowLeft'), 'DIV')).toBe(-1)
    expect(stepOfKey(key('ArrowRight'), 'BUTTON')).toBe(1)
    expect(stepOfKey(key('ArrowUp'), 'DIV')).toBe(0)
    expect(stepOfKey(key('ArrowLeft', { altKey: true }), 'DIV')).toBe(0)
    expect(stepOfKey(key('ArrowRight', { defaultPrevented: true }), 'DIV')).toBe(0)
    expect(stepOfKey(key('ArrowRight'), 'VIDEO')).toBe(0)
  })
})
