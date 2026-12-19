import { describe, expect, it } from 'vitest'
import {
  CARD_GAP,
  MAX_CARD_SCALE,
  cardRect,
  fullRect,
  overviewLayout,
  placementOf,
  positionAfterClose,
  quickSwitchTarget,
  resist,
  shouldDismiss,
  snapIndex,
} from './mobileOverview'

// 384×680 휴대폰 화면에서 하단 바 자리를 뺀 데스크톱 영역
const bounds = { width: 384, height: 620 }

describe('overviewLayout', () => {
  it('fits the card between the overview head and the hint', () => {
    const l = overviewLayout(bounds)
    expect(l.window).toEqual({ x: 8, y: 8, width: 368, height: 604 })
    expect(l.scale).toBeLessThanOrEqual(MAX_CARD_SCALE)
    expect(l.top + l.card.height).toBeLessThanOrEqual(bounds.height - 72)
    // 양옆 카드가 보인다.
    expect((bounds.width - l.card.width) / 2 - CARD_GAP).toBeGreaterThanOrEqual(24)
  })

  it('never exceeds the maximum scale on a tall screen', () => {
    expect(overviewLayout({ width: 384, height: 2000 }).scale).toBe(MAX_CARD_SCALE)
  })
})

describe('cardRect', () => {
  it('centers the card at the position and spaces the others by the card width and gap', () => {
    const l = overviewLayout(bounds)
    const mid = cardRect(1, 1, l, bounds)
    expect(mid.x + mid.width / 2).toBeCloseTo(bounds.width / 2)
    const next = cardRect(2, 1, l, bounds)
    expect(next.x - (mid.x + mid.width)).toBeCloseTo(CARD_GAP)
    // 끄는 동안의 소수 위치
    expect(cardRect(1, 1.5, l, bounds).x).toBeCloseTo(mid.x - (l.card.width + CARD_GAP) / 2)
  })
})

describe('fullRect', () => {
  it('puts the window at the position in place and its neighbours beside it', () => {
    const l = overviewLayout(bounds)
    expect(fullRect(2, 2, l)).toEqual(l.window)
    // 빠른 전환과 같이 두 창 사이는 16px이다.
    expect(fullRect(3, 2, l).x - (l.window.x + l.window.width)).toBe(CARD_GAP)
    expect(fullRect(1, 2, l).x).toBe(l.window.x - l.window.width - CARD_GAP)
  })
})

describe('placementOf', () => {
  it('maps a rect to translate and scale from the window place', () => {
    const l = overviewLayout(bounds)
    expect(placementOf(l.window, l)).toEqual({ x: 0, y: 0, scale: 1 })
    const card = cardRect(0, 0, l, bounds)
    const p = placementOf(card, l)
    expect(p.scale).toBeCloseTo(l.scale)
    expect(p.x).toBeCloseTo(card.x - 8)
    expect(p.y).toBeCloseTo(card.y - 8)
  })
})

describe('resist', () => {
  it('follows inside the range and resists past the ends', () => {
    expect(resist(1.5, 3)).toBe(1.5)
    expect(resist(-1, 3)).toBeGreaterThan(-1)
    expect(resist(-1, 3)).toBeLessThan(0)
    expect(resist(3, 3)).toBeGreaterThan(2)
    expect(resist(3, 3)).toBeLessThan(3)
  })
})

describe('snapIndex', () => {
  it('snaps to the nearest card when released slowly', () => {
    expect(snapIndex(1.4, 0, 3)).toBe(1)
    expect(snapIndex(1.6, 0, 3)).toBe(2)
  })

  it('moves to the next card in the fling direction', () => {
    expect(snapIndex(1.2, 0.002, 3)).toBe(2)
    expect(snapIndex(1.8, -0.002, 3)).toBe(1)
  })

  it('stays within the cards', () => {
    expect(snapIndex(2.2, 0.002, 3)).toBe(2)
    expect(snapIndex(-0.3, -0.002, 3)).toBe(0)
  })
})

describe('quickSwitchTarget', () => {
  it('switches after a short slow swipe past the ratio', () => {
    expect(quickSwitchTarget(2, 1.75, 0, 3)).toBe(1)
    expect(quickSwitchTarget(0, 0.3, 0, 3)).toBe(1)
  })

  it('stays on the window after a tiny swipe', () => {
    expect(quickSwitchTarget(1, 1.1, 0, 3)).toBe(1)
    expect(quickSwitchTarget(1, 0.9, 0, 3)).toBe(1)
  })

  it('follows a fling, even back toward the start', () => {
    expect(quickSwitchTarget(1, 1.05, 0.002, 3)).toBe(2)
    expect(quickSwitchTarget(1, 1.6, -0.002, 3)).toBe(1)
  })

  it('lands on the nearest window after a long swipe and stays within the windows', () => {
    expect(quickSwitchTarget(0, 1.9, 0, 4)).toBe(2)
    expect(quickSwitchTarget(2, 2.4, 0, 3)).toBe(2)
    expect(quickSwitchTarget(0, -0.3, 0, 3)).toBe(0)
  })
})

describe('shouldDismiss', () => {
  it('closes after a long or fast swipe up', () => {
    expect(shouldDismiss(-200, 0, 450)).toBe(true)
    expect(shouldDismiss(-60, -1.2, 450)).toBe(true)
  })

  it('keeps the window on a short slow swipe, a tiny flick or a swipe down', () => {
    expect(shouldDismiss(-60, -0.2, 450)).toBe(false)
    expect(shouldDismiss(-10, -2, 450)).toBe(false)
    expect(shouldDismiss(120, 2, 450)).toBe(false)
  })
})

describe('positionAfterClose', () => {
  it('keeps the same card in the middle when an earlier one closes', () => {
    expect(positionAfterClose(2, 0, 3)).toBe(1)
  })

  it('brings the next card in when the middle one closes', () => {
    expect(positionAfterClose(1, 1, 2)).toBe(1)
    // 마지막 카드가 닫히면 이전 카드
    expect(positionAfterClose(2, 2, 2)).toBe(1)
    // 끄기를 시작할 때 다시 잰 위치는 조금 어긋날 수 있다.
    expect(positionAfterClose(1.002, 1, 2)).toBe(1)
    expect(positionAfterClose(0.998, 1, 2)).toBe(1)
  })
})
