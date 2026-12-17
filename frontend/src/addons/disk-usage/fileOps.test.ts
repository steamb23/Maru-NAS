import { afterEach, describe, expect, it, vi } from 'vitest'
import { blockedReason, byParent, itemOf, movedNames } from './fileOps'

describe('movedNames', () => {
  const job = { status: 'done', names: ['a', 'b'], failures: [], skipped: 0, error: undefined }

  it('온전히 복사한 항목만 원본을 옮긴다', () => {
    expect(movedNames(job)).toEqual(['a', 'b'])
    expect(movedNames({ ...job, status: 'failed', failures: [{ item: 'a' }] })).toEqual(['b'])
  })

  it('취소했거나 멈췄거나 건너뛴 파일이 있으면 원본을 모두 남긴다', () => {
    expect(movedNames({ ...job, status: 'cancelled' })).toEqual([])
    expect(movedNames({ ...job, error: new Error('x') })).toEqual([])
    expect(movedNames({ ...job, skipped: 1 })).toEqual([])
  })
})

describe('항목', () => {
  it('이름 없는 묶음은 다루지 않는다', () => {
    const base = { size: 1, files: 1, dirs: 0, uid: 0 }
    expect(itemOf('/d', { ...base, name: 'x', type: 'dir' })?.path).toBe('/d/x')
    expect(itemOf('/d', { ...base, name: '', type: 'small' })).toBeNull()
  })

  it('든 폴더별로 나눈다', () => {
    const it_ = (path: string) => ({ path, name: path.slice(path.lastIndexOf('/') + 1), type: 'file' as const, size: 1 })
    const got = byParent([it_('/d/a'), it_('/d/e/b'), it_('/d/c')])
    expect([...got.keys()]).toEqual(['/d', '/d/e'])
    expect(got.get('/d')).toHaveLength(2)
  })
})

describe('blockedReason', () => {
  afterEach(() => vi.unstubAllGlobals())

  // visible은 파일 탐색기에 보이는 폴더다. 그 밖은 서버처럼 outside_roots로 거절한다.
  const serve = (visible: string, info: object = { access: { read: true, write: true } }) =>
    vi.stubGlobal('fetch', (url: string) => {
      const path = new URLSearchParams(url.slice(url.indexOf('?'))).get('path') ?? ''
      const ok = path === visible || path.startsWith(`${visible}/`)
      const base = { path, name: 'x', type: 'dir', size: 1, modTime: 0, mode: 0o755, uid: 1000, gid: 100 }
      const body = ok ? { ...base, ...info } : { error: 'outside', code: 'outside_roots' }
      return Promise.resolve(new Response(JSON.stringify(body), { status: ok ? 200 : 403, headers: { 'Content-Type': 'application/json' } }))
    })
  const reasonOf = (path: string) => blockedReason([{ path, name: path.slice(path.lastIndexOf('/') + 1), type: 'dir', size: 1 }], new AbortController().signal)

  it('공유 폴더 자신과 탐색기에 보이지 않는 곳을 가른다', async () => {
    serve('/srv/d/photos')
    expect(await reasonOf('/srv/d/photos/a')).toBeNull()
    expect(await reasonOf('/srv/d/photos')).toBe('diskUsage.blocked.root')
    expect(await reasonOf('/srv/d/docker')).toBe('diskUsage.blocked.outside')
  })

  it('쓸 수 없는 폴더는 이유를 준다', async () => {
    serve('/srv/d/photos', { access: { read: true, write: false } })
    expect(await reasonOf('/srv/d/photos/a')).toBe('diskUsage.blocked.denied')
    serve('/srv/d/photos', { shareReadOnly: true })
    expect(await reasonOf('/srv/d/photos/a')).toBe('diskUsage.blocked.readOnly')
  })
})
