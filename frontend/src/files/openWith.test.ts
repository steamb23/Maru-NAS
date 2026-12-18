import { describe, expect, it, vi } from 'vitest'
import type { FileItem, OpenWithRule, Preferences } from '../api/types.gen'
import { defaultKindOf, openableFile } from './kinds'
import { canChoose, extLabel, openMenuItems, openWithMenu, parseExt, resolveKind, ruleFor, ruleKey, targetLabel, validExt, withRule } from './openWith'
import { createOpenWithStore } from './openWithStore'

const file = (name: string, extra: Partial<FileItem> = {}): FileItem => ({ name, type: 'file', state: 'ok', ...extra })

describe('다른 형식으로 열기와 연결', () => {
  const rules: OpenWithRule[] = [
    { ext: '', viewer: 'text' },
    { ext: 'log', viewer: 'text' },
    { ext: 'jpg', viewer: 'text' },
    { ext: 'bin', viewer: 'html' },
  ]

  it('열 수 있는 항목은 일반 파일과 파일로 가는 링크뿐이다', () => {
    expect(openableFile(file('a'))).toBe(true)
    expect(openableFile(file('a', { type: 'symlink', linkType: 'file' }))).toBe(true)
    expect(openableFile(file('a', { type: 'symlink', linkType: 'dir' }))).toBe(false)
    expect(openableFile(file('a', { type: 'dir' }))).toBe(false)
    expect(openableFile(file('a', { type: 'other' }))).toBe(false)
    expect(openableFile(file('a', { badName: true }))).toBe(false)
    expect(openableFile(file('a', { state: 'gone' }))).toBe(false)
  })

  it('사용자가 정한 연결이 먼저고, 없으면 확장자로 정한 기본 보기다', () => {
    expect(resolveKind(file('README'), rules)).toBe('text')
    expect(resolveKind(file('README'), [])).toBeNull()
    expect(resolveKind(file('.bashrc'), rules)).toBe('text')
    expect(resolveKind(file('server.LOG'), rules)).toBe('text')
    expect(resolveKind(file('사진.jpg'), rules)).toBe('text')
    expect(resolveKind(file('사진.png'), rules)).toBe('image')
    // 모르는 형식(다른 버전이 저장한 값)은 무시한다.
    expect(resolveKind(file('a.bin'), rules)).toBeNull()
    expect(ruleFor(rules, 'bin')).toBeNull()
    // 폴더·사라진 항목은 연결이 있어도 열지 않는다.
    expect(resolveKind(file('x', { type: 'dir' }), rules)).toBeNull()
    expect(resolveKind(file('x.log', { state: 'gone' }), rules)).toBeNull()
  })

  it('열쇠는 소문자 확장자이고 숨김 파일 이름 자체는 확장자가 아니다', () => {
    expect(ruleKey('a.TXT')).toBe('txt')
    expect(ruleKey('Makefile')).toBe('')
    expect(ruleKey('.bashrc')).toBe('')
    expect(ruleKey('a.')).toBe('')
    expect(defaultKindOf('a.md')).toBe('text')
    expect(defaultKindOf('a.zip')).toBeNull()
  })

  it('연결을 바꾸고 지우며 순서를 지킨다', () => {
    const base: OpenWithRule[] = [
      { ext: 'a', viewer: 'text' },
      { ext: 'b', viewer: 'image' },
    ]
    expect(withRule(base, 'b', 'pdf')).toEqual([
      { ext: 'a', viewer: 'text' },
      { ext: 'b', viewer: 'pdf' },
    ])
    expect(withRule(base, '', 'text')).toEqual([...base, { ext: '', viewer: 'text' }])
    expect(withRule(base, 'a', null)).toEqual([{ ext: 'b', viewer: 'image' }])
    expect(withRule(base, 'z', null)).toEqual(base)
    expect(base).toHaveLength(2)
  })

  it('입력한 확장자를 열쇠로 바꾸고 쓸 수 없는 값은 거른다', () => {
    expect(parseExt(' .LOG ')).toBe('log')
    expect(parseExt('사진')).toBe('사진')
    expect(parseExt('c++')).toBe('c++')
    for (const bad of ['', '.', '..log', 'tar.gz', 'a/b', 'a\\b', 'a b', 'a\tb', 'a\u0001', 'a'.repeat(33), '가'.repeat(11)]) {
      expect(parseExt(bad)).toBeNull()
    }
    expect(parseExt('a'.repeat(32))).toBe('a'.repeat(32))
  })

  it('이름에서 나온 열쇠도 저장할 수 있을 때만 고르게 한다', () => {
    expect(validExt('')).toBe(true)
    expect(validExt('log')).toBe(true)
    expect(validExt('LOG')).toBe(false)
    expect(canChoose('README')).toBe(true)
    expect(canChoose('server.LOG')).toBe(true)
    // 마지막 점 뒤가 확장자이므로 공백이나 긴 꼬리가 열쇠가 될 수 있다.
    expect(ruleKey('2024. 12월 회의록')).toBe(' 12월 회의록')
    expect(canChoose('2024. 12월 회의록')).toBe(false)
    expect(canChoose('Dr. Smith letter')).toBe(false)
    expect(canChoose(`a.${'x'.repeat(33)}`)).toBe(false)
  })

  it('하위 메뉴는 형식마다 열고 지금 형식에 체크하며, 고르기가 있을 때만 끝에 둔다', () => {
    const open = vi.fn()
    const choose = vi.fn()
    const menu = openWithMenu('text', open, choose)
    expect(menu.items.map((i) => i.id)).toEqual(['open-image', 'open-video', 'open-audio', 'open-pdf', 'open-text', 'sep', 'choose'])
    const text = menu.items[4]
    expect(text.kind === 'action' && text.checked).toBe(true)
    if (menu.items[0].kind === 'action') menu.items[0].onSelect()
    expect(open).toHaveBeenCalledWith('image')
    expect(openWithMenu(null, open).items.map((i) => i.id)).not.toContain('choose')
  })

  it('열기 항목은 열 형식이 있을 때만 미리보기를 두고, 열 수 있는 파일에만 하위 메뉴를 둔다', () => {
    const open = vi.fn()
    const choose = vi.fn()
    const ids = (items: ReturnType<typeof openMenuItems>) => items.map((i) => i.id)
    expect(ids(openMenuItems(file('a.png'), [], open))).toEqual(['preview', 'openWith'])
    expect(ids(openMenuItems(file('a.iso'), [], open))).toEqual(['openWith'])
    expect(ids(openMenuItems(file('README'), rules, open))).toEqual(['preview', 'openWith'])
    expect(openMenuItems(file('a', { type: 'dir' }), rules, open)).toEqual([])
    expect(openMenuItems(file('a.png', { badName: true }), rules, open)).toEqual([])
    const [preview] = openMenuItems(file('server.log'), rules, open)
    if (preview.kind === 'action') preview.onSelect()
    expect(open).toHaveBeenCalledWith('text')
    // 고르기는 저장할 수 있는 열쇠에만 둔다.
    const sub = (name: string) => openMenuItems(file(name), [], open, { onChoose: choose }).find((i) => i.kind === 'submenu')
    expect(sub('a.png')?.kind === 'submenu' && sub('a.png')?.items.map((i) => i.id)).toContain('choose')
    expect(sub('2024. 12월 회의록')?.kind === 'submenu' && sub('2024. 12월 회의록')?.items.map((i) => i.id)).not.toContain('choose')
    // 막으면 보이되 누를 수 없고 이유를 붙인다.
    const blocked = openMenuItems(file('a.png'), [], open, { blocked: 'diskUsage.blocked.outside' })
    expect(blocked.every((i) => i.kind !== 'separator' && i.disabled && i.detailKey === 'diskUsage.blocked.outside')).toBe(true)
  })

  it('확장자 이름은 목록과 문장에서 다르게 쓴다', () => {
    const t = (key: string, params?: Record<string, string>) => `${key}${params ? JSON.stringify(params) : ''}`
    expect(extLabel('log', t)).toBe('.log')
    expect(extLabel('', t)).toBe('settings.openWith.noExtension')
    expect(targetLabel('log', t)).toBe('files.openWith.target{"ext":".log"}')
    expect(targetLabel('', t)).toBe('files.openWith.targetNone')
  })
})

describe('연결 저장소', () => {
  const setup = (prefs: Preferences = {}) => {
    const saved: OpenWithRule[][] = []
    let fail = false
    const store = createOpenWithStore({
      fetchPreferences: async () => prefs,
      saveOpenWith: async (r) => {
        saved.push([...r])
        if (fail) throw new Error('save')
      },
    })
    return { store, saved, failNext: () => (fail = true) }
  }

  it('불러오기 전에는 바꾸지 않고, 불러온 뒤 바꾸면 목록 전체를 저장한다', async () => {
    const { store, saved } = setup({ openWith: { rules: [{ ext: 'log', viewer: 'text' }] } })
    expect(store.getState().set('md', 'text')).toBe(false)
    await store.getState().load('alice')
    expect(store.getState().rules).toEqual([{ ext: 'log', viewer: 'text' }])
    expect(store.getState().set('', 'text')).toBe(true)
    await vi.waitFor(() => expect(saved).toHaveLength(1))
    expect(saved[0]).toEqual([
      { ext: 'log', viewer: 'text' },
      { ext: '', viewer: 'text' },
    ])
  })

  it('저장할 수 없는 열쇠는 더하지 않는다', async () => {
    const { store, saved } = setup()
    await store.getState().load('alice')
    expect(store.getState().set(' 12월 회의록', 'text')).toBe(false)
    expect(store.getState().set('LOG', 'text')).toBe(false)
    expect(store.getState().rules).toEqual([])
    expect(saved).toEqual([])
  })

  it('저장이 실패하면 알리고 다음 저장이 성공하면 지운다', async () => {
    const { store, failNext } = setup()
    await store.getState().load('alice')
    failNext()
    store.getState().set('log', 'text')
    await vi.waitFor(() => expect(store.getState().saveFailed).toBe(true))
  })

  it('다른 사용자면 받기 전에 비운다', async () => {
    let resolve: (p: Preferences) => void = () => {}
    const prefs: Preferences[] = [{ openWith: { rules: [{ ext: 'log', viewer: 'text' }] } }]
    const store = createOpenWithStore({
      fetchPreferences: () => (prefs.length ? Promise.resolve(prefs.shift()!) : new Promise((r) => (resolve = r))),
      saveOpenWith: async () => {},
    })
    await store.getState().load('alice')
    expect(store.getState().rules).toHaveLength(1)
    const pending = store.getState().load('bob')
    expect(store.getState().rules).toEqual([])
    expect(store.getState().status).toBe('loading')
    resolve({})
    await pending
    expect(store.getState().status).toBe('ready')
  })

  it('불러오지 못하면 기본 보기로 열고 저장하지 않는다', async () => {
    const store = createOpenWithStore({
      fetchPreferences: () => Promise.reject(new Error('down')),
      saveOpenWith: async () => {},
    })
    await store.getState().load('alice')
    expect(store.getState().status).toBe('error')
    expect(store.getState().set('log', 'text')).toBe(false)
  })
})
