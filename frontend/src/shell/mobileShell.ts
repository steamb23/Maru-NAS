// 모바일 셸(휴대폰 브라우저용 화면) 계산. DOM에 의존하지 않아 node 환경에서 테스트한다.
//
// 모바일 셸은 데스크톱 셸과 같은 창 저장소·창 DOM을 쓰고 그리는 방식만 바꾼다. 창은 하나씩 데스크톱의 최대화 창과
// 같은 자리(tileRect의 max)에 꽉 차게 그리고, 작업표시줄 대신 하단 바(MobileBar)가 지금 창과 전환을 맡는다.
// 저장소의 위치·크기·타일은 바꾸지 않으므로 데스크톱 셸로 돌아가면 원래 배치가 그대로 있다.
// 켜는 방식은 브라우저별 설정(자동·항상·끄기)이고, 자동은 기기 화면의 짧은 변으로 판단한다.
import { isOneOf } from '../api/guards'
import { type WindowAppId, isMultiInstance } from '../windows/apps'
import type { Rect, Size } from '../windows/geometry'
import type { WindowState } from '../windows/store'
import { tileRect } from '../windows/tiling'
import type { ContextMenuItem } from './contextMenu'

export type MobileShellSetting = 'auto' | 'always' | 'off'

export const MOBILE_SHELL_SETTINGS: readonly MobileShellSetting[] = ['auto', 'always', 'off']

export const DEFAULT_MOBILE_SHELL_SETTING: MobileShellSetting = 'auto'

// 자동일 때 기기 화면의 짧은 변이 이보다 작으면 모바일 셸을 쓴다. 가로로 돌린 휴대폰도 짧은 변은 그대로이고,
// 짧은 변이 이 값 이상인 태블릿은 데스크톱 셸을 쓴다.
export const MOBILE_SCREEN_LIMIT = 600

// 하단 바의 위치 점은 창이 이 수까지일 때 그리고, 넘으면 "2/8"처럼 숫자로 보인다.
export const MAX_POSITION_DOTS = 5

// mobileShellSettingOf는 저장된 값을 설정으로 읽는다. 없거나 모르는 값이면 자동이다.
export function mobileShellSettingOf(v: unknown): MobileShellSetting {
  return isOneOf(v, MOBILE_SHELL_SETTINGS) ? v : DEFAULT_MOBILE_SHELL_SETTING
}

// usesMobileShell은 모바일 셸을 쓸지다. screen은 브라우저 창이 아니라 기기 화면(window.screen)의 크기다.
// 브라우저 창 크기로 재면 높이가 낮은 데스크톱 브라우저 창이나 가상 키보드를 연 태블릿까지 모바일 셸로 바뀐다.
export function usesMobileShell(setting: MobileShellSetting, screen: Size): boolean {
  if (setting === 'always') return true
  if (setting === 'off') return false
  const short = Math.min(screen.width, screen.height)
  return short > 0 && short < MOBILE_SCREEN_LIMIT
}

// mobileWindowRect는 모바일 셸에서 창을 그릴 자리다. 데스크톱의 최대화 창과 같은 계산이라
// 화면 가장자리와 하단 바에서 FLOAT_GAP만큼 떨어진다.
export function mobileWindowRect(bounds: Size): Rect {
  return tileRect('max', 0, bounds)
}

// PillState는 하단 바 가운데 알약이 보일 내용이다. 보이는 창이 있으면 그 창과 작업표시줄 순서의 위치,
// 없으면(바탕화면) 열린 창 수다.
export type PillState =
  | { kind: 'window'; win: WindowState; index: number; count: number }
  | { kind: 'desktop'; count: number }

// pillState는 windows[](작업표시줄 순서)와 보이는 창 id(selectActiveId)로 알약의 내용을 정한다.
export function pillState(windows: readonly WindowState[], activeId: string | null): PillState {
  const index = activeId === null ? -1 : windows.findIndex((w) => w.id === activeId)
  if (index < 0) return { kind: 'desktop', count: windows.length }
  return { kind: 'window', win: windows[index], index, count: windows.length }
}

// showsPositionDots는 알약에 위치 점을 그릴지다. 창이 하나이거나 너무 많으면 그리지 않는다.
export function showsPositionDots(count: number): boolean {
  return count > 1 && count <= MAX_POSITION_DOTS
}

// MobileWindowMenuActions는 알약을 길게 눌러 여는 창 메뉴의 동작이다.
export interface MobileWindowMenuActions {
  newWindow: (appId: WindowAppId) => void
  showDesktop: () => void
  close: (id: string) => void
}

// windowMenuItems는 알약을 길게 눌러 여는 지금 창의 메뉴다: (창을 여러 개 여는 앱이면 "새 창") / "바탕화면으로" / "닫기".
// 메뉴가 하단 바 위로 열리므로 닫기를 맨 아래(누른 자리 가까이)에 둔다. 보이는 창이 없으면 빈 목록(메뉴를 열지 않음)이다.
export function windowMenuItems(win: WindowState | undefined, actions: MobileWindowMenuActions): ContextMenuItem[] {
  if (!win) return []
  const head: ContextMenuItem[] = isMultiInstance(win.appId)
    ? [
        {
          kind: 'action',
          id: 'new-window',
          labelKey: 'window.newWindow',
          icon: 'window-new-symbolic',
          onSelect: () => actions.newWindow(win.appId),
        },
      ]
    : []
  return [
    ...head,
    {
      kind: 'action',
      id: 'show-desktop',
      labelKey: 'mobileBar.showDesktop',
      icon: 'user-desktop-symbolic',
      onSelect: actions.showDesktop,
    },
    { kind: 'separator', id: 'sep-close' },
    {
      kind: 'action',
      id: 'close',
      labelKey: 'window.close',
      icon: 'window-close-symbolic',
      onSelect: () => actions.close(win.id),
    },
  ]
}

// 모바일 셸의 토스트는 아래로 밀어 내린다. 이 거리(px) 넘게 밀었거나, 빠르게(px/ms) 조금이라도 밀었으면 내린다.
export const TOAST_SWIPE_DISTANCE = 40
const TOAST_SWIPE_SPEED = 0.5
const TOAST_SWIPE_MIN = 12

export function toastSwipeDismisses(dy: number, velocity: number): boolean {
  return dy > TOAST_SWIPE_DISTANCE || (velocity > TOAST_SWIPE_SPEED && dy > TOAST_SWIPE_MIN)
}

// 가상 키보드와 가로 화면(.claude/rules/frontend-shell.md의 "모바일 셸")

// 레이아웃 높이가 이만큼(px) 줄었거나 키보드가 이만큼 덮으면 가상 키보드가 열린 것으로 본다. 위쪽 주소 표시줄이
// 접히고 펴지는 차이(약 56px)보다 크고, 가장 낮은 키보드(약 200px)보다 작다.
export const KEYBOARD_MIN_HEIGHT = 120

// 브라우저 UI(주소 표시줄, 하단 도구 막대)가 접히고 펴지는 높이(browserUi)보다 이만큼(px) 더 줄어야 키보드로 본다.
// Android Edge의 하단 주소 표시줄과 도구 막대는 함께 약 125px이라, KEYBOARD_MIN_HEIGHT만으로는 도구 막대가 다시
// 펴진 것을 키보드로 오해한다(입력칸에 포커스가 남은 채 키보드가 닫히면 하단 바가 숨은 채로 남았다).
export const KEYBOARD_UI_MARGIN = 40

// ViewportSample은 브라우저 창의 지금 값이다. layout은 레이아웃 뷰포트(innerWidth·innerHeight), visual은
// visualViewport의 높이와 레이아웃 뷰포트 안의 위쪽 위치다.
export interface ViewportSample {
  layoutWidth: number
  layoutHeight: number
  visualHeight: number
  visualTop: number
}

export interface KeyboardState {
  open: boolean
  // 셸을 줄일 위쪽·아래쪽 거리(px). 키보드가 레이아웃 뷰포트를 줄이지 않고 덮기만 하는 브라우저에서만 0보다 크다.
  top: number
  inset: number
}

// keyboardState는 가상 키보드가 열렸는지와 셸을 줄일 거리다. baseline은 같은 폭에서 본 가장 큰 레이아웃 높이,
// editing은 입력칸(또는 안을 알 수 없는 iframe)에 포커스가 있는지, browserUi는 브라우저 UI가 접히고 펴지는
// 높이(100lvh - 100svh)다. 입력하지 않는 동안 화면이 줄면(두 손가락 확대 등) 키보드로 보지 않는다.
// - interactive-widget=resizes-content를 따르는 브라우저(Android Chrome)는 레이아웃 높이 자체가 준다. baseline은
//   브라우저 UI가 접혔을 때의 높이일 수 있으므로, 브라우저 UI 높이보다 넉넉히 더 줄어야 키보드로 본다
// - 따르지 않는 브라우저는 레이아웃 높이는 그대로이고 visualViewport만 준다. 셸을 그만큼 줄인다
export function keyboardState(v: ViewportSample, baseline: number, editing: boolean, browserUi = 0): KeyboardState {
  const inset = Math.max(0, Math.round(v.layoutHeight - v.visualHeight - v.visualTop))
  const shrunk = baseline - v.layoutHeight
  const minShrunk = Math.max(KEYBOARD_MIN_HEIGHT, browserUi + KEYBOARD_UI_MARGIN)
  if (!editing || (inset < KEYBOARD_MIN_HEIGHT && shrunk < minShrunk)) return { open: false, top: 0, inset: 0 }
  return { open: true, top: Math.max(0, Math.round(v.visualTop)), inset }
}

// isLandscape는 하단 바 대신 왼쪽 레일을 쓸지다. 키보드가 열려 높이가 줄어도 바뀌지 않게 지금 높이가 아니라
// 같은 폭에서 본 가장 큰 높이(baseline)와 비교한다. 기기 방향(screen.orientation)은 쓰지 않는다: 데스크톱
// 브라우저에서 "항상"으로 켠 좁은 창도 세로로 보여야 한다.
export function isLandscape(width: number, baseline: number): boolean {
  return width > baseline
}

// Baseline은 같은 폭에서 본 가장 큰 레이아웃 높이와 가장 큰 브라우저 UI 높이다.
export interface Baseline {
  width: number
  height: number
  browserUi: number
}

// nextBaseline은 지금 값을 더한 Baseline이다. 폭이 바뀌면(회전) 지금 값에서 다시 시작한다. browserUi는 입력하지
// 않는 동안 잰 값만 넘긴다(null이면 이전 값을 둔다. 키보드가 뷰포트 단위를 함께 줄이는 브라우저가 있다).
export function nextBaseline(prev: Baseline | null, width: number, height: number, browserUi: number | null = null): Baseline {
  if (!prev || prev.width !== width) return { width, height, browserUi: browserUi ?? 0 }
  return {
    width,
    height: Math.max(prev.height, height),
    browserUi: browserUi === null ? prev.browserUi : Math.max(prev.browserUi, browserUi),
  }
}
