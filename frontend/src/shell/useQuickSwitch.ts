// 모바일 셸의 빠른 전환: 하단 바의 알약을 좌우로 밀면 이전·다음 창이 꽉 찬 크기로 옆에서 따라 들어오고, 손을 떼면
// 민 방향의 창(조금만 밀었으면 원래 창, 던졌으면 던진 방향의 창)에 붙어 그 창으로 바뀐다. 순서는 개요와 같은 작업표시줄 순서다.
// 제스처는 하단 바 안에서만 받으므로 브라우저의 가장자리 뒤로 가기와 겹치지 않는다.
//
// 창 요소는 카드 개요와 같이 개별 속성 translate로 옮긴다(cardMotion.ts). 미는 동안 창 저장소의 switching을 켜서
// 가려진·최소화된 창도 그리고, 끝나면 그 창을 복원하고 끈다(창 컴포넌트가 준 값을 지운다).
import { type PointerEvent, useLayoutEffect, useRef } from 'react'
import { flushSync } from 'react-dom'
import type { Size } from '../windows/geometry'
import { selectActiveId, useWindowStore } from '../windows/store'
import { type CardStyle, setCardStyle, windowEl } from './cardMotion'
import { CARD_GAP, fullRect, overviewLayout, placementOf, quickSwitchTarget, resist } from './mobileOverview'
import { useMobileOverviewStore } from './mobileOverviewStore'
import { withoutMinimizeAnimation } from './useWindowAnimation'

// 이 거리 이상 가로로 움직여야 빠른 전환으로 본다. 그 전에는 누르기·길게 누르기다.
const SWITCH_THRESHOLD = 10
// 손을 뗄 때 속도를 재는 구간
const VELOCITY_WINDOW_MS = 100

interface SwitchDrag {
  pointerId: number
  x0: number
  y0: number
  mode: 'switch' | 'ignore' | null
  // 시작할 때의 창 순서와 그때 보이던 창의 자리
  ids: string[]
  p0: number
  p: number
  samples: { t: number; x: number }[]
}

export interface QuickSwitch {
  handlers: {
    onPointerDown: (e: PointerEvent<HTMLElement>) => void
    onPointerMove: (e: PointerEvent<HTMLElement>) => void
    onPointerUp: (e: PointerEvent<HTMLElement>) => void
    onPointerCancel: (e: PointerEvent<HTMLElement>) => void
  }
  // 마지막 누름이 빠른 전환이었는지. 그 누름의 click(개요 열기)을 무시하는 데 쓴다.
  switched: () => boolean
}

// onStart는 빠른 전환이 시작될 때 부른다(길게 누르기 대기를 멈춘다). enabled가 false면(가로 화면의 레일, 알약이
// 정사각형 버튼이라 밀 자리가 없다) 시작하지 않는다.
export function useQuickSwitch(bounds: Size, onStart: () => void, enabled = true): QuickSwitch {
  const latest = useRef({ bounds, onStart })
  useLayoutEffect(() => {
    latest.current = { bounds, onStart }
  })
  const drag = useRef<SwitchDrag | null>(null)
  const switched = useRef(false)

  const styleAt = (i: number, p: number): CardStyle => {
    const layout = overviewLayout(latest.current.bounds)
    const at = placementOf(fullRect(i, p, layout), layout)
    return { translate: `${at.x}px ${at.y}px`, scale: '1', opacity: '1' }
  }

  // place는 시작할 때의 창들을 위치 p에 놓는다. 마지막 애니메이션을 돌려준다.
  const place = (ids: readonly string[], p: number, animate: boolean): Animation | null => {
    let last: Animation | null = null
    ids.forEach((id, i) => {
      const el = windowEl(id)
      if (el) last = setCardStyle(el, styleAt(i, p), animate) ?? last
    })
    return last
  }

  const finish = (d: SwitchDrag, target: number) => {
    const id = d.ids[target]
    const exists = id !== undefined && useWindowStore.getState().windows.some((w) => w.id === id)
    const { setSwitching } = useMobileOverviewStore.getState()
    if (!exists) {
      flushSync(() => setSwitching(false))
      return
    }
    withoutMinimizeAnimation([id], () => {
      useWindowStore.getState().restore(id)
      setSwitching(false)
    })
  }

  const end = (e: PointerEvent<HTMLElement>, cancelled: boolean) => {
    const d = drag.current
    if (!d || d.pointerId !== e.pointerId) return
    drag.current = null
    if (d.mode !== 'switch') return
    const first = d.samples[0]
    const dt = Math.max(1, e.timeStamp - first.t)
    const step = overviewLayout(latest.current.bounds).window.width + CARD_GAP
    const velocity = cancelled ? 0 : -(e.clientX - first.x) / dt / step
    const target = quickSwitchTarget(d.p0, resist(d.p, d.ids.length), velocity, d.ids.length)
    const a = place(d.ids, target, true)
    if (a) a.onfinish = () => finish(d, target)
    else finish(d, target)
  }

  return {
    handlers: {
      onPointerDown: (e) => {
        switched.current = false
        if (!enabled || e.button !== 0 || drag.current) return
        const s = useMobileOverviewStore.getState()
        if (s.open || s.switching) return
        drag.current = {
          pointerId: e.pointerId,
          x0: e.clientX,
          y0: e.clientY,
          mode: null,
          ids: [],
          p0: 0,
          p: 0,
          samples: [{ t: e.timeStamp, x: e.clientX }],
        }
      },
      onPointerMove: (e) => {
        const d = drag.current
        if (!d || d.pointerId !== e.pointerId || d.mode === 'ignore') return
        const dx = e.clientX - d.x0
        d.samples.push({ t: e.timeStamp, x: e.clientX })
        while (d.samples.length > 2 && e.timeStamp - d.samples[0].t > VELOCITY_WINDOW_MS) d.samples.shift()
        if (!d.mode) {
          const dy = e.clientY - d.y0
          if (Math.hypot(dx, dy) < SWITCH_THRESHOLD) return
          const s = useWindowStore.getState()
          const active = selectActiveId(s)
          // 세로로 움직였거나, 보이는 창이 없거나(바탕화면) 창이 하나뿐이면 바꿀 창이 없다.
          if (Math.abs(dx) <= Math.abs(dy) || !active || s.windows.length < 2) {
            d.mode = 'ignore'
            return
          }
          d.mode = 'switch'
          d.ids = s.windows.map((w) => w.id)
          d.p0 = d.ids.indexOf(active)
          switched.current = true
          latest.current.onStart()
          e.currentTarget.setPointerCapture(e.pointerId)
          // 가려진 창도 그리게 한 뒤 바로 자리를 준다(그리기 전에 놓아 겹쳐 보이지 않게).
          flushSync(() => useMobileOverviewStore.getState().setSwitching(true))
        }
        const step = overviewLayout(latest.current.bounds).window.width + CARD_GAP
        d.p = d.p0 - dx / step
        place(d.ids, resist(d.p, d.ids.length), false)
      },
      onPointerUp: (e) => end(e, false),
      onPointerCancel: (e) => end(e, true),
    },
    switched: () => switched.current,
  }
}
