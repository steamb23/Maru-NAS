import { describe, expect, it } from 'vitest'
import type { ComposeImage, ComposeImagesResponse } from '../../api/types.gen'
import {
  DEFAULT_IMAGE_SORT,
  groupImages,
  imageKey,
  imageLabel,
  imageListView,
  imageSummary,
  matchFilter,
  matchImage,
  nameParts,
  nextImageSort,
  pruneCandidates,
  pruneResult,
  pruneTotal,
  pullRefs,
  referenceError,
  removePlan,
  shortDigest,
  sizeIsLowerBound,
  sortImages,
  usersOf,
  withoutLoading,
} from './images'

const id = (c: string) => `sha256:${c.repeat(64)}`

const image = (over: Partial<ComposeImage>): ComposeImage => ({
  repository: 'example/web',
  tag: '1.0',
  ref: 'example/web:1.0',
  pullRef: 'example/web:1.0',
  ids: [id('1')],
  digests: [],
  inUse: false,
  projects: [],
  update: 'current',
  size: 100,
  created: '2026-11-01T00:00:00Z',
  ...over,
})

const web = image({ inUse: true, projects: ['web'], update: 'available', size: 300 })
const web2 = image({ tag: '0.9', ref: 'example/web:0.9', pullRef: 'example/web:0.9', ids: [id('2')], size: 200, created: '2026-10-01T00:00:00Z' })
const db = image({ repository: 'example/db', tag: '16', ref: 'example/db:16', pullRef: 'example/db:16', ids: [id('3')], inUse: true, projects: ['cloud', 'web'], update: 'failed' })
const dangling = image({ repository: '<none>', tag: '<none>', ref: undefined, pullRef: undefined, ids: [id('4'), id('5')], update: 'na', size: 50, created: undefined })
const pinned = image({ repository: 'example/media', tag: '<none>', ref: undefined, pullRef: `example/media@${id('a')}`, ids: [id('6')], update: 'na', size: 10 })
const tool = image({ repository: 'registry.example.com:5000/team/tool', tag: '1.2', ref: 'registry.example.com:5000/team/tool:1.2', pullRef: 'registry.example.com:5000/team/tool:1.2', ids: [id('7')], update: 'timeout' })
const all = [dangling, tool, web, pinned, db, web2]

const compare = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true })

describe('이미지 표', () => {
  it('이름 칸은 레지스트리·네임스페이스, 이름, 태그로 나눈다', () => {
    expect(nameParts(tool)).toEqual({ prefix: 'registry.example.com:5000/team/', name: 'tool', tag: '1.2' })
    expect(nameParts(image({ repository: 'nginx', tag: 'latest' }))).toEqual({ prefix: '', name: 'nginx', tag: 'latest' })
    expect(nameParts(dangling)).toEqual({ prefix: '', name: '', tag: null })
    expect(nameParts(pinned)).toEqual({ prefix: 'example/', name: 'media', tag: null })
    expect(imageKey(dangling)).toBe('<none>:<none>')
    expect(imageLabel(web)).toBe('example/web:1.0')
    expect(imageLabel(dangling)).toBe('4'.repeat(12))
    expect(imageLabel(pinned)).toBe(`example/media@${'6'.repeat(12)}`)
    expect(shortDigest(id('b'))).toBe(`sha256:${'b'.repeat(12)}`)
  })

  it('거르기와 찾기', () => {
    expect(all.filter((im) => matchFilter(im, 'used'))).toEqual([web, db])
    expect(all.filter((im) => matchFilter(im, 'unused'))).toEqual([dangling, tool, pinned, web2])
    expect(all.filter((im) => matchFilter(im, 'updates'))).toEqual([web])
    expect(all.filter((im) => matchImage(im, 'CLOUD'))).toEqual([db])
    expect(all.filter((im) => matchImage(im, '0.9'))).toEqual([web2])
    expect(all.filter((im) => matchImage(im, '5555'))).toEqual([dangling])
    expect(all.filter((im) => matchImage(im, '  '))).toEqual(all)
  })

  it('정렬: 이름은 태그 없는 이미지를 뒤로, 크기·만든 때는 큰 것부터 연다', () => {
    expect(sortImages(all, DEFAULT_IMAGE_SORT, compare)).toEqual([db, pinned, web2, web, tool, dangling])
    expect(nextImageSort(DEFAULT_IMAGE_SORT, 'size')).toEqual({ key: 'size', dir: 'desc' })
    expect(nextImageSort({ key: 'size', dir: 'desc' }, 'size')).toEqual({ key: 'size', dir: 'asc' })
    expect(nextImageSort(DEFAULT_IMAGE_SORT, 'name')).toEqual({ key: 'name', dir: 'desc' })
    expect(sortImages(all, { key: 'size', dir: 'desc' }, compare).map((im) => im.size)).toEqual([300, 200, 100, 100, 50, 10])
    expect(sortImages(all, { key: 'update', dir: 'asc' }, compare)[0]).toBe(web)
    expect(sortImages(all, { key: 'usage', dir: 'asc' }, compare).slice(0, 2)).toEqual([db, web])
    expect(sortImages(all, { key: 'created', dir: 'desc' }, compare).at(-1)).toBe(dangling)
  })

  it('요약은 개수, 크기 합계, 업데이트 수다', () => {
    // 태그 없는 이미지를 합친 행(id 둘)의 크기는 OMV가 가장 큰 값을 주므로 합계는 하한이다.
    expect(imageSummary(all)).toEqual({ count: 6, size: 760, sizeAtLeast: true, updates: 1 })
    expect(imageSummary([web, web2]).sizeAtLeast).toBe(false)
    expect([sizeIsLowerBound(dangling), sizeIsLowerBound(pinned)]).toEqual([true, false])
  })

  it('묶기: 같은 저장소의 태그를 묶고 태그 없는 이미지는 맨 뒤 한 묶음이다', () => {
    const groups = groupImages(sortImages(all, DEFAULT_IMAGE_SORT, compare))
    expect(groups.map((g) => [g.key, g.images.length, g.count])).toEqual([
      ['example/db', 1, 1],
      ['example/web', 2, 2],
      ['registry.example.com:5000/team/tool', 1, 1],
      ['\0untagged', 2, 3],
    ])
    const w = groups[1]
    expect([w.inUse, w.projects, w.updates, w.size, w.sizeAtLeast]).toEqual([true, ['web'], 1, 500, false])
    expect([groups[3].untagged, groups[3].sizeAtLeast]).toEqual([true, true])
  })

  it('삭제 계획: 쓰는 이미지는 빼고, 태그 없는 이미지는 id마다 지운다', () => {
    const plan = removePlan([web, web2, dangling, pinned, db])
    expect(plan.inUse).toEqual([web, db])
    expect(plan.targets).toEqual([
      { target: 'example/web:0.9', label: 'example/web:0.9', size: 200 },
      { target: id('4'), label: '4'.repeat(12), size: 0 },
      { target: id('5'), label: '5'.repeat(12), size: 0 },
      { target: id('6'), label: `example/media@${'6'.repeat(12)}`, size: 10 },
    ])
    // 태그 없는 행이 하나라도 쓰이면 통째로 뺀다.
    expect(removePlan([{ ...dangling, inUse: true }]).targets).toEqual([])
  })

  it('모두 지우기 대상과 결과', () => {
    expect(pruneCandidates(all, 'dangling')).toEqual([dangling, pinned])
    expect(pruneCandidates(all, 'all')).toEqual([dangling, tool, pinned, web2])
    const out = `Deleted Images:\nuntagged: example/web:0.9\nuntagged: example/web@${id('c')}\ndeleted: ${id('2')}\ndeleted: ${id('4')}\n\nTotal reclaimed space: 1.2GB\n`
    expect(pruneResult(out, [id('2'), id('4'), id('5')])).toEqual({ deleted: 2, untagged: 2, reclaimed: '1.2GB' })
    expect(pruneResult('Total reclaimed space: 0B\n', [id('2')])).toEqual({ deleted: 0, untagged: 0, reclaimed: '0B' })
  })

  it('모두 지우기 결과: docker가 함께 적는 레이어 줄은 이미지로 세지 않는다', () => {
    // Docker 29의 실제 출력 모양(digest는 합성 값): 이미지 하나에 지운 레이어 줄이 뒤따른다.
    const out = [
      'Deleted Images:',
      'untagged: example/tool:3.20',
      `untagged: example/tool@${id('a')}`,
      `deleted: ${id('3')}`,
      `deleted: ${id('d')}`,
      `deleted: ${id('6')}`,
      `deleted: ${id('e')}`,
      '',
      'Total reclaimed space: 7.808MB',
    ].join('\n')
    expect(pruneResult(out, [id('3'), id('6'), id('9')])).toEqual({ deleted: 2, untagged: 2, reclaimed: '7.808MB' })
    // id 앞의 sha256: 유무와 대소문자는 가리지 않는다.
    expect(pruneResult(`deleted: ${id('b')}\n`, ['B'.repeat(64)]).deleted).toBe(1)
    // 지운 것은 있는데 목록의 이미지와 하나도 맞지 않으면 수를 모른다.
    expect(pruneResult(`deleted: ${id('d')}\nTotal reclaimed space: 2B\n`, [id('3')])).toEqual({
      deleted: null,
      untagged: 0,
      reclaimed: '2B',
    })
  })

  it('모두 지우기 수: 합친 태그 없는 행은 id마다, 같은 이미지의 다른 태그는 한 번만 센다', () => {
    const a = image({ ref: '', repository: '<none>', tag: '<none>', ids: [id('7'), id('8')], size: 30 })
    const b = image({ tag: '1.0', ref: 'example/x:1.0', ids: [id('9')], size: 50 })
    const c = image({ tag: 'stable', ref: 'example/x:stable', ids: [id('9')], size: 50 })
    expect(pruneTotal([a, b, c])).toEqual({ count: 3, size: 80, sizeAtLeast: true })
    expect(pruneTotal([b, c])).toEqual({ count: 1, size: 50, sizeAtLeast: false })
    expect(pruneTotal([image({ ids: [], size: 5 })])).toEqual({ count: 1, size: 5, sizeAtLeast: false })
    expect(pruneTotal([])).toEqual({ count: 0, size: 0, sizeAtLeast: false })
  })

  it('다시 받기는 받을 참조가 있는 이미지만, 쓰는 프로젝트는 받기 전 목록에서 찾는다', () => {
    expect(pullRefs([web, dangling, pinned, web])).toEqual(['example/web:1.0', `example/media@${id('a')}`])
    expect(usersOf(all, ['example/web:1.0', 'example/db:16'])).toEqual(['cloud', 'web'])
    expect(usersOf(all, ['example/none:1'])).toEqual([])
  })
})

describe('이미지 참조 검사', () => {
  // 백엔드 images_test.go의 TestReferences와 같은 값이다.
  const good = [
    'nginx',
    'nginx:1.27',
    'example/web:1.0',
    'library/redis:7-alpine',
    'ghcr.io/owner/app:v1.2.3',
    'registry.example.com:5000/team/tool:1.2',
    'localhost:5000/a_b/c__d/e-f:latest',
    `example/media@sha256:${'b'.repeat(64)}`,
    `example/web:1.0@sha256:${'c'.repeat(64)}`,
    'a' + 'b'.repeat(200),
    ' example/web:1.0 ',
    'Example/web:1',
  ]
  it.each(good)('%s는 받을 수 있다', (s) => {
    expect(referenceError(s)).toBeNull()
  })

  const bad = [
    '-v',
    '--help',
    'web:',
    ':1',
    'web:1:2',
    'web@sha256:abc',
    'web:-x',
    '/web',
    'web/',
    'a,b',
    'web:1<br/>other',
    'web;rm',
    'web$(id)',
    'web`id`',
    'web|cat',
    'web&',
    'web 1',
    'web\n1',
    'ex..ample/web',
    'web:' + 't'.repeat(129),
  ]
  it.each(bad)('%j는 형식 오류다', (s) => {
    expect(referenceError(s)).toBe('invalid')
  })

  it('빈 값, 대문자 저장소, 긴 이름은 따로 알린다', () => {
    expect(referenceError('   ')).toBe('empty')
    expect(referenceError('Nginx')).toBe('uppercase')
    expect(referenceError('example/Web:1')).toBe('uppercase')
    expect(referenceError('ghcr.io/Owner/App:v1')).toBe('uppercase')
    expect(referenceError('a'.repeat(256))).toBe('tooLong')
  })
})

describe('목록 상태', () => {
  const response = (over: Partial<ComposeImagesResponse>): ComposeImagesResponse => ({
    sources: ['omv-compose'],
    runtimeStopped: false,
    images: [],
    loaded: true,
    local: false,
    loading: false,
    ...over,
  })
  const firstLoad = response({ loaded: false, loading: true, loadingSince: '2026-11-30T09:00:00Z' })

  it('목록을 받은 적 없이 요청이 실패하면 받는 중이던 응답이 남아 있어도 받지 못함이다', () => {
    expect(imageListView(null, 'loading')).toBe('loading')
    expect(imageListView(firstLoad, 'ok')).toBe('loading')
    expect(imageListView(firstLoad, 'disconnected')).toBe('failed')
    expect(imageListView(null, 'disconnected')).toBe('failed')
  })

  it('받은 목록이 있으면 요청이 실패해도 목록을 보인다', () => {
    expect(imageListView(response({ images: [web] }), 'disconnected')).toBe('table')
    expect(imageListView(response({ images: [web], loading: true }), 'ok')).toBe('table')
  })

  it('목록이 비었으면 Docker가 도는지에 따라 정지 안내나 빈 목록이다', () => {
    expect(imageListView(response({ runtimeStopped: true }), 'ok')).toBe('stopped')
    expect(imageListView(response({ runtimeStopped: true, loading: true }), 'ok')).toBe('stopped')
    expect(imageListView(response({}), 'ok')).toBe('empty')
  })

  it('요청이 실패하면 받는 중 표시를 뗀다', () => {
    expect(withoutLoading(firstLoad)).toEqual({ ...firstLoad, loading: false, loadingSince: undefined })
    const idle = response({ images: [web] })
    expect(withoutLoading(idle)).toBe(idle)
    expect(withoutLoading(null)).toBeNull()
    const checking = response({ local: true, images: [{ ...web, update: 'checking' }, web] })
    expect(withoutLoading(checking)?.images.map((im) => im.update)).toEqual(['na', web.update])
  })
})
