// 모바일 셸의 카드 개요 계산. DOM에 의존하지 않아 node 환경에서 테스트한다.
//
// 개요는 열린 창을 작업표시줄 순서대로 가로로 늘어놓은 카드다. 카드는 복제본이 아니라 창 요소 자체를 줄여 보인 것이고,
// 창 애니메이션이 쓰는 transform과 겹치지 않게 개별 속성(translate, scale)으로 옮긴다(MobileOverview.tsx).
// 위치 p는 가운데에 오는 카드의 번호이고 끄는 동안 소수가 된다. 좌표는 데스크톱 영역(하단 바 제외) 왼쪽 위가 원점이다.
import type { Rect, Size } from '../windows/geometry'
import { mobileWindowRect } from './mobileShell'

// 이웃한 카드 사이 간격. 빠른 전환에서 꽉 찬 창 사이 간격도 같다(가장자리 간격 FLOAT_GAP 두 개).
export const CARD_GAP = 16
// 카드 위 머리(앱 아이콘, 제목, 닫기 버튼)의 높이
export const CARD_LABEL_HEIGHT = 40
// 개요 맨 위 머리(열린 창 수, 모두 닫기)의 높이
export const OVERVIEW_HEAD_HEIGHT = 56
// 카드 아래 안내 문구와 위치 표시의 높이
export const OVERVIEW_FOOT_HEIGHT = 72
// 카드는 창보다 이 비율보다 크게 그리지 않는다. 양옆 카드가 보여야 넘길 수 있다는 것을 안다.
export const MAX_CARD_SCALE = 0.75
// 양옆 카드가 화면에 최소한 이만큼 보인다.
export const MIN_CARD_PEEK = 24
const MIN_CARD_SCALE = 0.2

// 이 속도(카드/ms) 이상으로 놓으면 가까운 카드 대신 미는 방향의 다음 카드에 붙는다.
export const FLING_SPEED = 0.001
// 위로 이만큼(카드 높이 비율) 밀거나, 이 속도(px/ms) 이상으로 던지면 창을 닫는다.
export const DISMISS_RATIO = 0.35
export const DISMISS_SPEED = 0.8
// 던져서 닫을 때도 이 거리(px)는 밀어야 한다(누르다 흔들린 것을 닫기로 보지 않게).
export const DISMISS_MIN_DISTANCE = 24
// 첫 카드 앞, 마지막 카드 뒤로 끌면 이 비율로만 따라온다.
const EDGE_RESISTANCE = 0.35

export interface OverviewLayout {
  // 꽉 찬 창의 자리(mobileWindowRect). 카드의 translate·scale은 이 자리를 기준으로 계산한다.
  window: Rect
  scale: number
  card: Size
  // 카드 위쪽 끝(카드 머리는 그 위에 붙는다)
  top: number
}

// overviewLayout은 데스크톱 영역 크기에서 카드 크기와 자리를 정한다. 카드 머리·개요 머리·아래 안내를 뺀 높이와,
// 양옆 카드가 보일 너비에 들어가는 가장 큰 비율(MAX_CARD_SCALE 이하)이다.
export function overviewLayout(bounds: Size): OverviewLayout {
  const window = mobileWindowRect(bounds)
  const room = bounds.height - OVERVIEW_HEAD_HEIGHT - CARD_LABEL_HEIGHT - OVERVIEW_FOOT_HEIGHT
  const across = bounds.width - 2 * (MIN_CARD_PEEK + CARD_GAP)
  const fit = window.width > 0 && window.height > 0 ? Math.min(room / window.height, across / window.width) : MAX_CARD_SCALE
  const scale = Math.max(MIN_CARD_SCALE, Math.min(MAX_CARD_SCALE, fit))
  return {
    window,
    scale,
    card: { width: window.width * scale, height: window.height * scale },
    top: OVERVIEW_HEAD_HEIGHT + CARD_LABEL_HEIGHT,
  }
}

// cardRect는 위치 p일 때 i번째 카드의 자리다. p번째 카드가 가로 가운데에 온다.
export function cardRect(i: number, p: number, layout: OverviewLayout, bounds: Size): Rect {
  const { card } = layout
  return {
    x: (bounds.width - card.width) / 2 + (i - p) * (card.width + CARD_GAP),
    y: layout.top,
    width: card.width,
    height: card.height,
  }
}

// fullRect는 위치 p일 때 i번째 창을 꽉 찬 크기로 나란히 놓은 자리다. p번째 창이 제자리(mobileWindowRect)에 오고,
// 이웃한 창은 CARD_GAP만큼 떨어져 옆에 있다. 개요를 열고 닫는 애니메이션의 시작·끝이다.
export function fullRect(i: number, p: number, layout: OverviewLayout): Rect {
  const { window } = layout
  return { ...window, x: window.x + (i - p) * (window.width + CARD_GAP) }
}

// Placement는 창 요소에 줄 translate(px)와 scale이다.
export interface Placement {
  x: number
  y: number
  scale: number
}

// placementOf는 창 요소(transform-origin이 왼쪽 위, 자리는 layout.window)를 rect에 보이게 하는 값이다.
export function placementOf(rect: Rect, layout: OverviewLayout): Placement {
  const { window } = layout
  return { x: rect.x - window.x, y: rect.y - window.y, scale: window.width > 0 ? rect.width / window.width : 1 }
}

// resist는 끄는 위치 p를 화면에 보일 위치로 바꾼다. 첫 카드 앞과 마지막 카드 뒤로는 덜 따라온다.
export function resist(p: number, count: number): number {
  const last = Math.max(0, count - 1)
  if (p < 0) return p * EDGE_RESISTANCE
  if (p > last) return last + (p - last) * EDGE_RESISTANCE
  return p
}

// snapIndex는 손을 뗀 위치 p와 속도(카드/ms, 다음 카드 쪽이 양수)로 붙을 카드를 정한다.
export function snapIndex(p: number, velocity: number, count: number): number {
  let target = Math.round(p)
  if (velocity > FLING_SPEED) target = Math.floor(p) + 1
  else if (velocity < -FLING_SPEED) target = Math.ceil(p) - 1
  return Math.min(Math.max(target, 0), Math.max(0, count - 1))
}

// 빠른 전환(하단 바를 좌우로 밀기)에서 창 폭의 이 비율 넘게 밀면 그 방향의 창으로 바꾼다. 바가 좁아 절반까지 밀기 어렵다.
export const QUICK_SWITCH_RATIO = 0.2

// quickSwitchTarget은 빠른 전환을 놓았을 때 보일 창의 순서다. p0은 시작할 때의 창, p는 놓은 위치, velocity는 위치/ms다.
// 던졌으면 개요와 같이 그 방향의 창, 아니면 QUICK_SWITCH_RATIO 넘게 민 방향의 창(더 멀리 밀었으면 가까운 창)이다.
export function quickSwitchTarget(p0: number, p: number, velocity: number, count: number): number {
  if (Math.abs(velocity) > FLING_SPEED) return snapIndex(p, velocity, count)
  const delta = p - p0
  let target = p0
  if (delta >= QUICK_SWITCH_RATIO) target = Math.max(Math.round(p), p0 + 1)
  else if (delta <= -QUICK_SWITCH_RATIO) target = Math.min(Math.round(p), p0 - 1)
  return Math.min(Math.max(target, 0), Math.max(0, count - 1))
}

// shouldDismiss는 카드를 위로 민 거리 dy(px, 위가 음수)와 속도 vy(px/ms)로 창을 닫을지 정한다.
export function shouldDismiss(dy: number, vy: number, cardHeight: number): boolean {
  if (dy >= 0) return false
  return -dy > cardHeight * DISMISS_RATIO || (vy < -DISMISS_SPEED && -dy > DISMISS_MIN_DISTANCE)
}

// positionAfterClose는 개요에서 창 하나가 닫힌 뒤 가운데에 둘 카드 번호다. 앞쪽 카드가 닫히면 한 칸 당기고,
// 가운데 카드가 닫히면 다음 카드(없으면 이전 카드)가 그 자리에 온다.
// p는 끄기를 시작할 때 다시 잰 값이라 소수일 수 있으므로 가까운 카드로 보고 비교한다.
export function positionAfterClose(p: number, closedIndex: number, remaining: number): number {
  const at = Math.round(p)
  const next = closedIndex < at ? at - 1 : at
  return Math.min(Math.max(next, 0), Math.max(0, remaining - 1))
}
