import { describe, expect, it } from 'vitest'
import type { WindowState } from '../windows/store'
import type { ContextMenuAction, ContextMenuItem } from './contextMenu'
import {
  type MobileWindowMenuActions,
  mobileShellSettingOf,
  mobileWindowRect,
  pillState,
  KEYBOARD_MIN_HEIGHT,
  isLandscape,
  keyboardState,
  nextBaseline,
  showsPositionDots,
  toastSwipeDismisses,
  usesMobileShell,
  windowMenuItems,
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

describe('windowMenuItems', () => {
  function recorder() {
    const calls: string[] = []
    const actions: MobileWindowMenuActions = {
      newWindow: (app) => calls.push(`newWindow ${app}`),
      showDesktop: () => calls.push('showDesktop'),
      close: (id) => calls.push(`close ${id}`),
    }
    return { calls, actions }
  }
  const action = (items: ContextMenuItem[], id: string) =>
    items.find((i): i is ContextMenuAction => i.kind === 'action' && i.id === id)

  it('offers going to the desktop and closing the visible window, close last', () => {
    const { calls, actions } = recorder()
    const items = windowMenuItems(win('a'), actions)
    expect(items.map((i) => i.id)).toEqual(['show-desktop', 'sep-close', 'close'])
    action(items, 'show-desktop')?.onSelect()
    action(items, 'close')?.onSelect()
    expect(calls).toEqual(['showDesktop', 'close a'])
  })

  it('adds a new window for apps that open several windows', () => {
    const { calls, actions } = recorder()
    const items = windowMenuItems(win('f', { appId: 'files' }), actions)
    expect(items[0].id).toBe('new-window')
    action(items, 'new-window')?.onSelect()
    expect(calls).toEqual(['newWindow files'])
  })

  it('opens no menu on the desktop', () => {
    expect(windowMenuItems(undefined, recorder().actions)).toEqual([])
  })
})

describe('toastSwipeDismisses', () => {
  it('dismisses after a long or quick swipe down', () => {
    expect(toastSwipeDismisses(48, 0)).toBe(true)
    expect(toastSwipeDismisses(16, 0.8)).toBe(true)
  })

  it('keeps the toast after a short slow swipe or a tiny flick', () => {
    expect(toastSwipeDismisses(24, 0.1)).toBe(false)
    expect(toastSwipeDismisses(6, 2)).toBe(false)
  })
})

describe('keyboardState', () => {
  const sample = (layoutHeight: number, visualHeight = layoutHeight, visualTop = 0) => ({
    layoutWidth: 384,
    layoutHeight,
    visualHeight,
    visualTop,
  })

  it('sees the keyboard when the layout viewport shrinks while typing (resizes-content)', () => {
    expect(keyboardState(sample(400), 680, true)).toEqual({ open: true, top: 0, inset: 0 })
  })

  it('shrinks the shell by the covered part when only the visual viewport shrinks', () => {
    expect(keyboardState(sample(680, 400), 680, true)).toEqual({ open: true, top: 0, inset: 280 })
    // 브라우저가 입력칸을 보이려고 화면을 위로 밀어 올린 경우
    expect(keyboardState(sample(680, 400, 100), 680, true)).toEqual({ open: true, top: 100, inset: 180 })
  })

  it('ignores the address bar, zooming and resizes while not typing', () => {
    expect(keyboardState(sample(624), 680, true).open).toBe(false)
    expect(keyboardState(sample(680, 300, 120), 680, false).open).toBe(false)
    expect(keyboardState(sample(400), 680, false)).toEqual({ open: false, top: 0, inset: 0 })
  })

  it('ignores a tall bottom toolbar coming back while the focus stays in a field (Android Edge)', () => {
    // 도구 막대가 접혔을 때 798, 펴졌을 때 673. 키보드가 닫히고 입력칸에 포커스가 남았다.
    expect(keyboardState(sample(673), 798, true, 125).open).toBe(false)
    expect(keyboardState(sample(673), 798, true).open).toBe(true)
    // 키보드는 도구 막대가 접힌 채로 열려도, 펴진 채로 열려도 보인다.
    expect(keyboardState(sample(798 - 280), 798, true, 125).open).toBe(true)
    expect(keyboardState(sample(673 - 280), 798, true, 125).open).toBe(true)
  })

  it('keeps the plain threshold for a short browser UI', () => {
    expect(keyboardState(sample(680 - KEYBOARD_MIN_HEIGHT), 680, true, 56).open).toBe(true)
    expect(keyboardState(sample(680 - 56), 680, true, 56).open).toBe(false)
  })
})

describe('isLandscape and nextBaseline', () => {
  it('compares the width with the tallest height seen at that width', () => {
    let b = nextBaseline(null, 384, 680)
    b = nextBaseline(b, 384, 400) // 키보드
    expect(b).toEqual({ width: 384, height: 680, browserUi: 0 })
    expect(isLandscape(384, b.height)).toBe(false)
    b = nextBaseline(b, 740, 330) // 회전
    expect(b).toEqual({ width: 740, height: 330, browserUi: 0 })
    expect(isLandscape(740, b.height)).toBe(true)
    // 주소 표시줄이 접혀 높이가 늘면 그 높이를 쓴다.
    expect(nextBaseline(b, 740, 380)).toEqual({ width: 740, height: 380, browserUi: 0 })
  })

  it('keeps the tallest browser UI measured while not typing at that width', () => {
    let b = nextBaseline(null, 384, 673, 125)
    b = nextBaseline(b, 384, 400, null) // 입력 중에는 재지 않는다
    expect(b).toEqual({ width: 384, height: 673, browserUi: 125 })
    b = nextBaseline(b, 384, 798, 0)
    expect(b).toEqual({ width: 384, height: 798, browserUi: 125 })
    // 회전하면 다시 잰다.
    expect(nextBaseline(b, 833, 300, null)).toEqual({ width: 833, height: 300, browserUi: 0 })
  })

  it('keeps a narrow window with the keyboard open in portrait', () => {
    const b = nextBaseline(nextBaseline(null, 360, 640), 360, 330)
    expect(isLandscape(360, b.height)).toBe(false)
  })
})
