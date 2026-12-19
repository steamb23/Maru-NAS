import { describe, expect, it } from 'vitest'
import type { WindowState } from '../windows/store'
import type { Translate } from '../windows/title'
import type { ContextMenuAction, ContextMenuItem } from './contextMenu'
import {
  type MobileWindowActions,
  mobileShellSettingOf,
  mobileWindowRect,
  pillState,
  showsPositionDots,
  usesMobileShell,
  windowListItems,
} from './mobileShell'
import { useMobileShellStore } from './mobileShellStore'

const win = (id: string, patch: Partial<WindowState> = {}): WindowState => ({
  id,
  appId: 'settings',
  instance: 1,
  x: 0,
  y: 0,
  width: 100,
  height: 100,
  z: 1,
  minimized: false,
  maximized: false,
  tile: null,
  ...patch,
})

const t: Translate = (key, params) => (params ? `${key} ${JSON.stringify(params)}` : key)

describe('mobileShellSettingOf', () => {
  it('reads known values and falls back to auto', () => {
    expect(mobileShellSettingOf('always')).toBe('always')
    expect(mobileShellSettingOf('off')).toBe('off')
    expect(mobileShellSettingOf('auto')).toBe('auto')
    expect(mobileShellSettingOf(null)).toBe('auto')
    expect(mobileShellSettingOf('mobile')).toBe('auto')
  })
})

describe('usesMobileShell', () => {
  it('uses the short side of the device screen when automatic', () => {
    // 세로·가로로 든 휴대폰
    expect(usesMobileShell('auto', { width: 384, height: 854 })).toBe(true)
    expect(usesMobileShell('auto', { width: 854, height: 384 })).toBe(true)
    // 태블릿과 데스크톱 모니터
    expect(usesMobileShell('auto', { width: 800, height: 1280 })).toBe(false)
    expect(usesMobileShell('auto', { width: 600, height: 960 })).toBe(false)
    expect(usesMobileShell('auto', { width: 1920, height: 1080 })).toBe(false)
  })

  it('stays on the desktop shell when the screen size is unknown', () => {
    expect(usesMobileShell('auto', { width: 0, height: 0 })).toBe(false)
  })

  it('follows always and off regardless of the screen', () => {
    expect(usesMobileShell('always', { width: 1920, height: 1080 })).toBe(true)
    expect(usesMobileShell('off', { width: 384, height: 854 })).toBe(false)
  })
})

describe('useMobileShellStore', () => {
  it('recomputes mobile when the setting or the screen changes', () => {
    const s = useMobileShellStore.getState()
    s.setSetting('auto')
    s.setScreen({ width: 1920, height: 1080 })
    expect(useMobileShellStore.getState().mobile).toBe(false)
    s.setScreen({ width: 384, height: 854 })
    expect(useMobileShellStore.getState().mobile).toBe(true)
    s.setSetting('off')
    expect(useMobileShellStore.getState().mobile).toBe(false)
    s.setSetting('always')
    s.setScreen({ width: 1920, height: 1080 })
    expect(useMobileShellStore.getState().mobile).toBe(true)
  })
})

describe('mobileWindowRect', () => {
  it('insets the window like a maximized desktop window', () => {
    // 384×680 화면에서 하단 바 자리(52 + 8)를 뺀 데스크톱 영역. 시안의 368×604와 같다.
    expect(mobileWindowRect({ width: 384, height: 620 })).toEqual({ x: 8, y: 8, width: 368, height: 604 })
  })
})

describe('pillState', () => {
  const windows = [win('a'), win('b'), win('c')]

  it('shows the visible window and its place in taskbar order', () => {
    expect(pillState(windows, 'b')).toEqual({ kind: 'window', win: windows[1], index: 1, count: 3 })
  })

  it('shows the desktop with the window count when no window is visible', () => {
    expect(pillState(windows, null)).toEqual({ kind: 'desktop', count: 3 })
    expect(pillState([], null)).toEqual({ kind: 'desktop', count: 0 })
  })
})

describe('showsPositionDots', () => {
  it('draws dots only for two to five windows', () => {
    expect(showsPositionDots(1)).toBe(false)
    expect(showsPositionDots(2)).toBe(true)
    expect(showsPositionDots(5)).toBe(true)
    expect(showsPositionDots(6)).toBe(false)
  })
})

describe('windowListItems', () => {
  function recorder() {
    const calls: string[] = []
    const actions: MobileWindowActions = {
      show: (id) => calls.push(`show ${id}`),
      showDesktop: () => calls.push('showDesktop'),
      closeMany: (ids) => calls.push(`closeMany ${ids.join(',')}`),
    }
    return { calls, actions }
  }
  const action = (items: ContextMenuItem[], id: string) =>
    items.find((i): i is ContextMenuAction => i.kind === 'action' && i.id === id)

  it('lists windows in taskbar order and checks the visible one', () => {
    const { calls, actions } = recorder()
    const windows = [win('a'), win('b', { appId: 'files', instance: 2 })]
    const items = windowListItems(t, windows, 'b', actions)
    expect(items.map((i) => i.id)).toEqual(['a', 'b', 'sep-windows', 'show-desktop', 'close', 'close-all'])
    expect(action(items, 'a')?.checked).toBe(false)
    expect(action(items, 'b')?.checked).toBe(true)
    expect(action(items, 'b')?.labelKey).toBe('window.numberedTitle')
    action(items, 'a')?.onSelect()
    action(items, 'show-desktop')?.onSelect()
    action(items, 'close')?.onSelect()
    action(items, 'close-all')?.onSelect()
    expect(calls).toEqual(['show a', 'showDesktop', 'closeMany b', 'closeMany a,b'])
  })

  it('disables going to the desktop and closing when no window is visible', () => {
    const { actions } = recorder()
    const items = windowListItems(t, [win('a', { minimized: true })], null, actions)
    expect(action(items, 'show-desktop')?.disabled).toBe(true)
    expect(action(items, 'close')?.disabled).toBe(true)
  })

  it('opens no menu without windows', () => {
    expect(windowListItems(t, [], null, recorder().actions)).toEqual([])
  })
})
