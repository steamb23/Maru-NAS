// 모바일 셸에서 창 요소(카드 개요, 빠른 전환)를 개별 속성 translate·scale·opacity로 옮기는 재생 도우미(DOM).
// 창 애니메이션(useWindowAnimation.ts)이 쓰는 transform과 겹치지 않는다. 값은 요소 style에 직접 주고 렌더링하지 않는다.
// 위치 계산은 mobileOverview.ts에 있다.
import { animationsEnabled } from './useWindowAnimation'
import { EASING } from './windowAnim'

export interface CardStyle {
  translate: string
  scale: string
  opacity: string
}

// 이 도우미가 만든 애니메이션의 id. 창 애니메이션과 구분해 멈춘다.
const CARD_ANIMATION = 'mobile-card'
export const CARD_MOVE_MS = 260

// windowEl은 창 id의 창 요소다(Window.tsx의 data-window).
export function windowEl(id: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`.window[data-window="${CSS.escape(id)}"]`)
}

function shownStyle(el: HTMLElement): CardStyle {
  const cs = getComputedStyle(el)
  return { translate: cs.translate, scale: cs.scale, opacity: cs.opacity }
}

function cancelCardAnimations(el: HTMLElement) {
  for (const a of el.getAnimations()) if (a.id === CARD_ANIMATION) a.cancel()
}

function write(el: HTMLElement, s: CardStyle) {
  el.style.translate = s.translate
  el.style.scale = s.scale
  el.style.opacity = s.opacity
}

// setCardStyle은 요소 style을 to로 바꾼다. animate면 from(없으면 지금 보이는 값)에서 to까지 애니메이션하고 그
// 애니메이션을 돌려준다. 애니메이션을 끈 설정이면 바로 바꾸고 null이다.
export function setCardStyle(
  el: HTMLElement,
  to: CardStyle,
  animate: boolean,
  from?: CardStyle,
  duration = CARD_MOVE_MS,
): Animation | null {
  const start = from ?? (animate ? shownStyle(el) : null)
  cancelCardAnimations(el)
  write(el, to)
  if (!animate || !start || !animationsEnabled()) return null
  return el.animate([{ ...start }, { ...to }], { duration, easing: EASING, id: CARD_ANIMATION })
}

// freezeCard는 재생 중인 애니메이션을 지금 보이는 자리에 멈춘다(끌기를 시작할 때).
export function freezeCard(el: HTMLElement) {
  const now = shownStyle(el)
  cancelCardAnimations(el)
  write(el, now)
}

// clearCardStyle은 준 값을 지워 창 요소를 제자리로 돌린다. 창 컴포넌트가 개요·빠른 전환이 끝날 때 부른다.
export function clearCardStyle(el: HTMLElement) {
  cancelCardAnimations(el)
  el.style.removeProperty('translate')
  el.style.removeProperty('scale')
  el.style.removeProperty('opacity')
}
