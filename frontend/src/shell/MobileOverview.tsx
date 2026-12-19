// 모바일 셸의 카드 개요. 하단 바의 알약을 누르면 열린 창이 그 자리에서 카드로 줄어들어 작업표시줄 순서대로 늘어선다.
// 좌우로 넘기고, 카드를 누르면 그 창으로 바꾸고, 위로 밀거나 ×를 누르면 닫는다. 바깥을 누르거나 Esc면 원래 화면으로 돌아간다.
//
// 카드는 복제본이 아니라 창 요소 자체다(창 DOM을 옮기거나 다시 그리지 않는다). 창 애니메이션(useWindowAnimation.ts)이
// transform을 쓰므로 카드 자리는 개별 속성 translate·scale로 주고, 끄는 동안에는 렌더링 없이 요소 style만 바꾼다.
// 계산은 mobileOverview.ts에 있다. 이 레이어는 카드 머리(아이콘, 제목, 닫기)와 누를 자리만 그린다.
import { type KeyboardEvent, type PointerEvent, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { IconImage } from '../icons/IconImage'
import { getApp, isPackageApp } from '../windows/apps'
import type { Rect, Size } from '../windows/geometry'
import { type WindowState, type WindowStore, selectActiveId, useWindowStore } from '../windows/store'
import { windowTitle } from '../windows/title'
import {
  CARD_GAP,
  type OverviewLayout,
  cardRect,
  fullRect,
  overviewLayout,
  placementOf,
  positionAfterClose,
  resist,
  shouldDismiss,
  snapIndex,
} from './mobileOverview'
import { type OverviewExit, setOverviewExitHandler, useMobileOverviewStore } from './mobileOverviewStore'
import { showsPositionDots } from './mobileShell'
import { animationsEnabled, withoutMinimizeAnimation } from './useWindowAnimation'
import { EASING } from './windowAnim'

// 카드로 줄어들고 펼쳐지는 시간과, 바탕화면으로 갈 때 사라지는 시간
const OVERVIEW_MS = 260
const FADE_MS = 160
// 이 거리 이상 움직여야 끌기(넘기기, 위로 밀기)로 본다. 그 전에는 누르기다.
const DRAG_THRESHOLD = 8
// 손을 뗄 때 속도를 재는 구간
const VELOCITY_WINDOW_MS = 100
// 창 없이 연 개요의 카드가 아래에서 떠오르는 거리
const RISE = 32

const { close, closeMany, minimize, restore } = useWindowStore.getState()

const windowEl = (id: string) => document.querySelector<HTMLElement>(`.window[data-window="${CSS.escape(id)}"]`)

interface Look {
  rect: Rect
  opacity: number
}

interface StyleValues {
  translate: string
  scale: string
  opacity: string
}

interface Drag {
  pointerId: number
  x0: number
  y0: number
  // 누를 때의 위치(끄는 동안 바뀌기 전)
  p0: number
  // 누른 카드의 창 id. 카드 밖이면 null이고 위로 밀어 닫지 않는다.
  id: string | null
  mode: 'scroll' | 'dismiss' | 'ignore' | null
  samples: { t: number; x: number; y: number }[]
}

// startIndex는 개요를 열 때 가운데에 둘 카드다. 보이는 창이 있으면 그 창, 바탕화면에서 열었으면 가장 최근에 쓴 창이다.
function startIndex(s: WindowStore): number {
  const { windows } = s
  const active = selectActiveId(s)
  if (active) return windows.findIndex((w) => w.id === active)
  let top = 0
  windows.forEach((w, i) => {
    if (w.z > windows[top].z) top = i
  })
  return top
}

const lift = (rect: Rect, dy: number): Rect => ({ ...rect, y: rect.y + dy })

const focusPill = () => document.querySelector<HTMLElement>('.mobile-pill')?.focus({ preventScroll: true })

export function MobileOverview({ bounds }: { bounds: Size }) {
  const open = useMobileOverviewStore((s) => s.open)
  const count = useWindowStore((s) => s.windows.length)
  // 마지막 창이 닫히면("모두 닫기" 등) 개요도 닫는다. 그리기 전에 닫아 바탕화면이 가려진 채 보이지 않게 한다.
  useLayoutEffect(() => {
    if (open && count === 0) useMobileOverviewStore.getState().close()
  }, [open, count])
  return open && count > 0 ? <OverviewLayer bounds={bounds} /> : null
}

function OverviewLayer({ bounds }: { bounds: Size }) {
  const { t } = useTranslation()
  const windows = useWindowStore((s) => s.windows)
  const ids = windows.map((w) => w.id)
  const layout = overviewLayout(bounds)
  // 애니메이션 콜백과 처리기가 늘 지금 값을 보게 한다. 아래 effect보다 먼저 선언해 그 effect들도 새 값을 본다.
  const latest = useRef({ ids, layout, bounds })
  useLayoutEffect(() => {
    latest.current = { ids, layout, bounds }
  })

  const rootRef = useRef<HTMLDivElement>(null)
  const cards = useRef(new Map<string, HTMLDivElement>())
  const running = useRef(new Map<HTMLElement, Animation>())
  // 가운데 카드의 위치. 끄는 동안에는 첫 카드 앞·마지막 카드 뒤로 나갈 수 있다(보일 때는 resist).
  const [initial] = useState(() => startIndex(useWindowStore.getState()))
  const pos = useRef(initial)
  // 위치 표시(점, 아이콘 줄)에 쓰는 가운데 카드. 끄는 동안에는 바꾸지 않고 붙을 때 바꾼다.
  const [current, setCurrent] = useState(initial)
  const drag = useRef<Drag | null>(null)
  const exiting = useRef(false)
  // 끌기로 끝난 누름 뒤의 click은 카드 고르기·바깥 누르기로 보지 않는다.
  const suppressClick = useRef(false)
  const prevIds = useRef(ids)

  // apply는 요소 style을 to로 바꾸고, from(없으면 지금 보이는 값)에서 애니메이션한다. 마지막 애니메이션을 돌려준다.
  const apply = (el: HTMLElement, to: StyleValues, animate: boolean, from?: StyleValues, duration = OVERVIEW_MS) => {
    const cs = getComputedStyle(el)
    const start = from ?? { translate: cs.translate, scale: cs.scale, opacity: cs.opacity }
    running.current.get(el)?.cancel()
    running.current.delete(el)
    el.style.translate = to.translate
    el.style.scale = to.scale
    el.style.opacity = to.opacity
    if (!animate || !animationsEnabled()) return null
    const a = el.animate([{ ...start }, { ...to }], { duration, easing: EASING })
    running.current.set(el, a)
    a.onfinish = () => {
      if (running.current.get(el) === a) running.current.delete(el)
    }
    return a
  }

  const windowStyle = (look: Look, l: OverviewLayout): StyleValues => {
    const p = placementOf(look.rect, l)
    return { translate: `${p.x}px ${p.y}px`, scale: String(p.scale), opacity: String(look.opacity) }
  }
  const cardStyle = (look: Look, l: OverviewLayout): StyleValues => ({
    translate: `${look.rect.x}px ${look.rect.y}px`,
    scale: String(look.rect.width / l.card.width),
    opacity: String(look.opacity),
  })

  // move는 창 하나(창 요소와 카드 머리)를 옮긴다. label은 카드 머리의 투명도다(창으로 펼칠 때 0).
  const move = (
    id: string,
    win: Look,
    label: number,
    animate: boolean,
    from?: { win: Look; label: number },
    duration?: number,
  ): Animation | null => {
    const l = latest.current.layout
    let last: Animation | null = null
    const w = windowEl(id)
    if (w) last = apply(w, windowStyle(win, l), animate, from && windowStyle(from.win, l), duration)
    const c = cards.current.get(id)
    if (c) {
      const a = apply(
        c,
        cardStyle({ rect: win.rect, opacity: label }, l),
        animate,
        from && cardStyle({ rect: from.win.rect, opacity: from.label }, l),
        duration,
      )
      last = last ?? a
    }
    return last
  }

  // placeAll은 위치 p에 맞게 모든 카드를 놓는다.
  const placeAll = (p: number, animate: boolean) => {
    const { ids: list, layout: l, bounds: b } = latest.current
    list.forEach((id, i) => move(id, { rect: cardRect(i, p, l, b), opacity: 1 }, 1, animate))
  }

  // freeze는 재생 중인 애니메이션을 지금 보이는 자리에 멈추고, 그 자리에서 가운데 카드 위치를 다시 잰다.
  const freeze = () => {
    for (const [el, a] of running.current) {
      const cs = getComputedStyle(el)
      el.style.translate = cs.translate
      el.style.scale = cs.scale
      el.style.opacity = cs.opacity
      a.cancel()
    }
    running.current.clear()
    const { ids: list, layout: l, bounds: b } = latest.current
    const id = list[Math.round(pos.current)] ?? list[0]
    const card = id ? cards.current.get(id) : undefined
    if (!card) return
    const x = parseFloat(getComputedStyle(card).translate) || 0
    const center = (b.width - l.card.width) / 2
    pos.current = list.indexOf(id) - (x - center) / (l.card.width + CARD_GAP)
  }

  // settle은 카드 i를 가운데에 두고 위치 표시를 맞춘다.
  const settle = (i: number, animate = true) => {
    pos.current = i
    setCurrent(i)
    placeAll(i, animate)
  }

  const finish = (exit: OverviewExit) => {
    const { close: closeOverview } = useMobileOverviewStore.getState()
    if (exit.kind === 'window') {
      withoutMinimizeAnimation([exit.id], () => {
        restore(exit.id)
        closeOverview()
      })
    } else if (exit.kind === 'desktop') {
      const open = useWindowStore.getState().windows.filter((w) => !w.minimized).map((w) => w.id)
      withoutMinimizeAnimation(open, () => {
        for (const id of open) minimize(id)
        closeOverview()
      })
    } else {
      flushSync(closeOverview)
    }
  }

  // exit은 개요를 닫는다. 창으로 돌아가면 모든 카드가 꽉 찬 크기로 펼쳐지며 그 창이 제자리에 오고,
  // 바탕화면으로 가면 카드가 사라진다. 애니메이션이 끝나면 저장소를 바꾸고 개요를 내린다.
  const exit = (e: OverviewExit) => {
    if (exiting.current) return
    exiting.current = true
    drag.current = null
    // 사라질 카드에 있던 포커스는 먼저 알약으로 옮긴다.
    if (rootRef.current?.contains(document.activeElement)) focusPill()
    const { ids: list, layout: l, bounds: b } = latest.current
    const active = selectActiveId(useWindowStore.getState())
    const target = e.kind === 'window' ? e.id : e.kind === 'back' ? active : null
    const ti = target ? list.indexOf(target) : -1
    let last: Animation | null = null
    if (ti >= 0) {
      list.forEach((id, i) => {
        last = move(id, { rect: fullRect(i, ti, l), opacity: 1 }, 0, true) ?? last
      })
    } else {
      list.forEach((id, i) => {
        const rect = lift(cardRect(i, resist(pos.current, list.length), l, b), RISE)
        last = move(id, { rect, opacity: 0 }, 0, true, undefined, FADE_MS) ?? last
      })
    }
    const done: OverviewExit = ti >= 0 && e.kind === 'window' ? e : e.kind === 'desktop' ? e : { kind: 'back' }
    const a = last as Animation | null
    if (a) a.onfinish = () => finish(done)
    else finish(done)
  }

  // 열 때: 보이던 창은 꽉 찬 자리에서 카드로 줄어들고 이웃한 창이 옆에서 들어온다. 바탕화면에서 열었으면
  // 카드가 아래에서 떠오른다. 닫힐 때(언마운트) 창 요소에 준 style을 지운다(같은 커밋에서 가려진 창이 다시 숨는다).
  useLayoutEffect(() => {
    const { ids: list, layout: l, bounds: b } = latest.current
    const start = pos.current
    const fromWindow = selectActiveId(useWindowStore.getState()) !== null
    list.forEach((id, i) => {
      const to: Look = { rect: cardRect(i, start, l, b), opacity: 1 }
      const from = fromWindow
        ? { win: { rect: fullRect(i, start, l), opacity: 1 }, label: 0 }
        : { win: { rect: lift(to.rect, RISE), opacity: 0 }, label: 0 }
      move(id, to, 1, true, from)
    })
    rootRef.current?.querySelector<HTMLElement>(`[data-card="${CSS.escape(list[start] ?? '')}"] .mobile-overview-hit`)
      ?.focus({ preventScroll: true })
    const removeHandler = setOverviewExitHandler((e) => exit(e))
    const anims = running.current
    const root = rootRef.current
    return () => {
      removeHandler()
      for (const a of anims.values()) a.cancel()
      anims.clear()
      for (const el of document.querySelectorAll<HTMLElement>('.window[data-window]')) {
        el.style.removeProperty('translate')
        el.style.removeProperty('scale')
        el.style.removeProperty('opacity')
      }
      // 개요 안에 있던 포커스는 알약으로 돌려준다.
      if (root?.contains(document.activeElement)) focusPill()
    }
    // 열릴 때 한 번만 재생한다. exit은 latest로 지금 값을 읽는다.
  }, [])

  // 창이 닫히면 남은 카드가 빈자리를 메우고, 새 창이 열리면(알림의 "열기" 등) 개요를 닫고 그 창을 보인다.
  const idsKey = ids.join(' ')
  useLayoutEffect(() => {
    const prev = prevIds.current
    const list = latest.current.ids
    prevIds.current = list
    if (exiting.current || prev.join(' ') === list.join(' ')) return
    if (list.some((id) => !prev.includes(id))) {
      exiting.current = true
      useMobileOverviewStore.getState().close()
      return
    }
    const closedIndex = prev.findIndex((id) => !list.includes(id))
    settle(positionAfterClose(pos.current, closedIndex, list.length))
  }, [idsKey])

  // 화면 크기가 바뀌면(회전) 애니메이션 없이 다시 놓는다. 처음 그릴 때는 여는 애니메이션을 끊지 않게 건너뛴다.
  const boundsKey = `${bounds.width}x${bounds.height}`
  const prevBounds = useRef(boundsKey)
  useLayoutEffect(() => {
    if (prevBounds.current === boundsKey) return
    prevBounds.current = boundsKey
    if (!exiting.current) placeAll(resist(pos.current, latest.current.ids.length), false)
  }, [boundsKey])

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    suppressClick.current = false
    if (exiting.current || e.button !== 0) return
    const target = e.target as Element
    if (target.closest('.mobile-overview-close')) return
    freeze()
    drag.current = {
      pointerId: e.pointerId,
      x0: e.clientX,
      y0: e.clientY,
      p0: pos.current,
      id: target.closest<HTMLElement>('[data-card]')?.dataset.card ?? null,
      mode: null,
      samples: [{ t: e.timeStamp, x: e.clientX, y: e.clientY }],
    }
  }

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d || d.pointerId !== e.pointerId) return
    const dx = e.clientX - d.x0
    const dy = e.clientY - d.y0
    d.samples.push({ t: e.timeStamp, x: e.clientX, y: e.clientY })
    while (d.samples.length > 2 && e.timeStamp - d.samples[0].t > VELOCITY_WINDOW_MS) d.samples.shift()
    if (!d.mode) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return
      if (Math.abs(dx) >= Math.abs(dy)) d.mode = 'scroll'
      else d.mode = dy < 0 && d.id ? 'dismiss' : 'ignore'
      // 끌기가 시작된 뒤에만 잡는다. 누르기만 했으면 click이 누른 카드 버튼으로 가야 한다.
      e.currentTarget.setPointerCapture(e.pointerId)
    }
    const { ids: list, layout: l, bounds: b } = latest.current
    if (d.mode === 'scroll') {
      pos.current = d.p0 - dx / (l.card.width + CARD_GAP)
      placeAll(resist(pos.current, list.length), false)
    } else if (d.mode === 'dismiss' && d.id) {
      const i = list.indexOf(d.id)
      const rect = lift(cardRect(i, resist(d.p0, list.length), l, b), Math.min(0, dy))
      // 창 요소는 투명도를 바꾸지 않는다(닫기 애니메이션이 투명도 1에서 시작한다). 카드 머리만 흐려진다.
      move(d.id, { rect, opacity: 1 }, Math.max(0, 1 + dy / (l.card.height * 0.5)), false)
    }
  }

  const endDrag = (e: PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const d = drag.current
    if (!d || d.pointerId !== e.pointerId) return
    drag.current = null
    const { ids: list, layout: l, bounds: b } = latest.current
    if (!d.mode) {
      // 애니메이션 도중에 누르기만 했으면(freeze로 멈춤) 가까운 카드에 다시 붙인다.
      if (pos.current !== Math.round(pos.current)) settle(Math.round(resist(pos.current, list.length)))
      return
    }
    suppressClick.current = true
    const first = d.samples[0]
    const dt = Math.max(1, e.timeStamp - first.t)
    if (d.mode === 'scroll') {
      const velocity = cancelled ? 0 : -(e.clientX - first.x) / dt / (l.card.width + CARD_GAP)
      settle(snapIndex(resist(pos.current, list.length), velocity, list.length))
    } else if (d.mode === 'dismiss' && d.id) {
      const dy = e.clientY - d.y0
      if (!cancelled && shouldDismiss(dy, (e.clientY - first.y) / dt, l.card.height)) {
        close(d.id)
      } else {
        const i = list.indexOf(d.id)
        move(d.id, { rect: cardRect(i, resist(d.p0, list.length), l, b), opacity: 1 }, 1, true)
      }
    } else {
      settle(Math.round(resist(pos.current, list.length)))
    }
  }

  // 카드 버튼은 키보드로도 쓴다. 포커스가 오면 그 카드를 가운데로, 좌우 화살표로 이웃 카드에 포커스한다.
  const focusCard = (i: number) => {
    const id = latest.current.ids[i]
    if (id) cards.current.get(id)?.querySelector<HTMLElement>('.mobile-overview-hit')?.focus({ preventScroll: true })
  }
  const onCardKeyDown = (e: KeyboardEvent, i: number) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault()
      focusCard(i + (e.key === 'ArrowRight' ? 1 : -1))
    }
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return
    e.preventDefault()
    exit({ kind: 'back' })
  }

  const n = windows.length
  return (
    <div
      ref={rootRef}
      className="mobile-overview"
      role="dialog"
      aria-label={t('mobileOverview.label')}
      onKeyDown={onKeyDown}
      onClick={(e) => {
        // 카드 밖(배경)을 누르면 연 화면으로 돌아간다.
        if (suppressClick.current) {
          suppressClick.current = false
          return
        }
        const target = e.target as Element
        if (!target.closest('[data-card], .mobile-overview-head, .mobile-overview-nav')) exit({ kind: 'back' })
      }}
    >
      <div className="mobile-overview-head">
        <h2>{t('mobileOverview.title', { count: n })}</h2>
        <button type="button" className="mobile-overview-close-all" onClick={() => closeMany(ids)}>
          {t('taskbar.closeAll')}
        </button>
      </div>
      <div
        className="mobile-overview-strip"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => endDrag(e, false)}
        onPointerCancel={(e) => endDrag(e, true)}
        onLostPointerCapture={(e) => {
          // 터치는 누른 카드 버튼이 포인터를 먼저 잡고 있다가 띠가 넘겨받을 때 버튼에서 이 이벤트가 올라온다.
          // 띠 자신이 잡은 포인터를 잃었을 때만 끌기를 끝낸다.
          if (e.target === e.currentTarget) endDrag(e, true)
        }}
      >
        {windows.map((w, i) => {
          const title = windowTitle(t, w)
          return (
            <div
              key={w.id}
              ref={(el) => {
                if (el) cards.current.set(w.id, el)
                else cards.current.delete(w.id)
              }}
              className="mobile-overview-card"
              data-card={w.id}
              style={{ width: layout.card.width, height: layout.card.height }}
            >
              <div className="mobile-overview-label">
                <IconImage name={getApp(w.appId).icon} size={20} app />
                <span className="mobile-overview-title">{title}</span>
                {isPackageApp(w.appId) && <span className="mobile-pill-badge">{t('addonPackages.badge')}</span>}
                <button
                  type="button"
                  className="mobile-overview-close"
                  aria-label={t('mobileOverview.closeWindow', { title })}
                  title={t('mobileOverview.closeWindow', { title })}
                  onClick={() => close(w.id)}
                >
                  <IconImage name="window-close-symbolic" size={16} />
                </button>
              </div>
              <button
                type="button"
                className="mobile-overview-hit"
                aria-label={t('mobileOverview.switchTo', { title })}
                onFocus={() => {
                  if (!drag.current && !exiting.current && Math.round(pos.current) !== i) settle(i)
                }}
                onKeyDown={(e) => onCardKeyDown(e, i)}
                onClick={() => {
                  if (suppressClick.current) suppressClick.current = false
                  else exit({ kind: 'window', id: w.id })
                }}
              />
            </div>
          )
        })}
      </div>
      <p className="mobile-overview-hint">{t('mobileOverview.hint')}</p>
      <OverviewNav windows={windows} current={current} onPick={(i) => settle(i)} />
    </div>
  )
}

// OverviewNav는 카드 아래 위치 표시다. 창이 2~5개면 점, 그보다 많으면 눌러서 바로 건너뛰는 앱 아이콘 줄이다.
function OverviewNav({
  windows,
  current,
  onPick,
}: {
  windows: readonly WindowState[]
  current: number
  onPick: (i: number) => void
}) {
  const { t } = useTranslation()
  const n = windows.length
  if (n <= 1) return null
  if (showsPositionDots(n)) {
    return (
      <div className="mobile-overview-nav dots" aria-hidden="true">
        {windows.map((w, i) => (
          <i key={w.id} className={i === current ? 'current' : undefined} />
        ))}
      </div>
    )
  }
  return (
    <div className="mobile-overview-nav icons">
      {windows.map((w, i) => (
        <button
          key={w.id}
          type="button"
          className={i === current ? 'current' : undefined}
          aria-label={t('mobileOverview.showCard', { title: windowTitle(t, w) })}
          aria-current={i === current || undefined}
          onClick={() => onPick(i)}
        >
          <IconImage name={getApp(w.appId).icon} size={24} app />
        </button>
      ))}
    </div>
  )
}
