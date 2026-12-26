// 파일 줄을 끌어 다른 폴더에 놓기. 자세히 목록·아이콘 보기(FileList)와 검색 결과(SearchView)가 함께 쓴다.
// 누른 줄에서 임계 거리를 넘게 움직이면 시작하고(그때 pointer capture를 잡아 그냥 누르기의 click은 줄에 그대로 간다),
// 놓은 곳의 data-drop-path 폴더를 알린다. 터치는 스크롤·길게 누르기 메뉴와 겹쳐 끌지 않는다.
import { type PointerEvent, type RefObject, useEffect, useLayoutEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { useLanguage } from '../i18n'
import type { EntriesDrop } from './entries'
import { within } from './paths'
import { NO_SELECTION, type Selection, isSelected, selectOne, selectedCount } from './selection'

// DRAG_THRESHOLD는 누른 줄에서 이만큼(px) 움직여야 끌기로 보는 거리다. DRAG_EDGE는 끄는 동안 목록 위·아래 가장자리에서
// 스크롤하는 띠의 높이, DRAG_FOLDERS는 놓을 수 없는 곳(자기 안)을 가리려고 보는 고른 폴더의 최대 수다.
const DRAG_THRESHOLD = 6
const DRAG_EDGE = 32
const DRAG_FOLDERS = 20_000
// DROP_KEYS는 끄는 이름표에 보이는, 놓으면 할 일이다.
const DROP_KEYS = { move: 'files.drag.move', copy: 'files.drag.copy', mixed: 'files.drag.mixed', trash: 'files.drag.trash' } as const

// DROP_TARGET은 끄는 동안 놓을 곳에 붙이는 클래스다. 다른 창의 요소에도 붙으므로 렌더 없이 요소에 직접 둔다.
export const DROP_TARGET = 'files-drop-target'

// rowIndexOf는 누른 요소가 든 줄(data-index)의 자리다. 줄이 아니면 null이다.
export function rowIndexOf(target: EventTarget | null): number | null {
  const row = target instanceof Element ? target.closest<HTMLElement>('[data-index]') : null
  return row ? Number(row.dataset.index) : null
}

// DragRow는 끄는 줄이다. folder면 그 안에는 놓을 수 없다. movable이 아니면 끌 수 없다.
export interface DragRow {
  name: string
  path: string
  folder: boolean
  movable: boolean
}

interface Options {
  scrollRef: RefObject<HTMLDivElement | null>
  canDrag: boolean
  selection: Selection
  // itemAt은 i번째 줄이다. 아직 받지 않았으면 없다.
  itemAt: (i: number) => DragRow | undefined
  // onStart는 끌기를 시작할 때다. sel은 끄는 줄이다(고르지 않은 줄을 끌면 그 줄 하나).
  onStart: (sel: Selection) => void
  // dropMode는 놓을 곳(data-drop-path)에서 할 일이다. null이면 놓을 수 없다.
  dropMode: (target: string) => EntriesDrop | null
  onDrop: (sel: Selection, target: string) => void
  // cancelLongPress는 길게 누르기 메뉴를 취소한다(끌기를 시작하면).
  cancelLongPress: () => void
}

// Drag는 누른 뒤 끌기가 시작되기 전후의 상태다.
interface Drag {
  pointerId: number
  x: number
  y: number
  index: number
  started: boolean
  sel: Selection
  // folders는 끄는 줄 가운데 받은 폴더의 경로다(그 안에는 놓을 수 없다).
  folders: string[]
  ghost: HTMLElement | null
  // mode는 지금 놓을 곳에서 할 일이다(이름표에 보인다).
  mode: EntriesDrop | null
  target: HTMLElement | null
  targetPath: string | null
  lastX: number
  lastY: number
  raf: number | undefined
  cleanup: () => void
}

export function useRowDrag(opts: Options) {
  const { t } = useTranslation()
  const lang = useLanguage()
  const optsRef = useRef(opts)
  useLayoutEffect(() => {
    optsRef.current = opts
  })
  const dragRef = useRef<Drag | null>(null)
  // suppressClick은 끌기를 끝낸 뒤 따라오는 click 하나를 무시하게 한다(놓은 자리의 줄을 고르거나 고르기를 지우지 않게).
  // Esc로 취소하면 놓기 전에 끝나므로 다음 click까지 남긴다. 다음 누름에서 지운다(click이 오지 않은 경우).
  const suppressClick = useRef(false)
  const consumeClick = () => {
    if (!suppressClick.current) return false
    suppressClick.current = false
    return true
  }

  const hitTest = (d: Drag) => {
    const el = document.elementFromPoint(d.lastX, d.lastY)?.closest<HTMLElement>('[data-drop-path]') ?? null
    const p = el?.dataset.dropPath ?? null
    const mode = p !== null && !d.folders.some((f) => within(p, f)) ? optsRef.current.dropMode(p) : null
    const next = mode ? el : null
    if (next !== d.target) {
      d.target?.classList.remove(DROP_TARGET)
      next?.classList.add(DROP_TARGET)
      d.target = next
      d.targetPath = mode ? p : null
    }
    if (mode !== d.mode) {
      d.mode = mode
      const label = d.ghost?.querySelector<HTMLElement>('.files-drag-mode')
      if (label) {
        label.textContent = mode ? t(DROP_KEYS[mode]) : ''
        label.hidden = mode === null
      }
      if (d.ghost) d.ghost.dataset.mode = mode ?? ''
    }
  }

  const startDrag = (d: Drag, e: PointerEvent<HTMLDivElement>) => {
    const item = opts.itemAt(d.index)
    if (!item) {
      dragRef.current = null
      return
    }
    d.started = true
    d.sel = isSelected(opts.selection, d.index) ? opts.selection : selectOne(d.index)
    opts.onStart(d.sel)
    const count = selectedCount(d.sel)
    let seen = 0
    for (const span of d.sel.spans) {
      for (let i = span.start; i < span.end && seen < DRAG_FOLDERS; i++, seen++) {
        const it = opts.itemAt(i)
        if (it?.folder) d.folders.push(it.path)
      }
    }
    e.currentTarget.setPointerCapture(e.pointerId)
    opts.cancelLongPress()
    const ghost = document.createElement('div')
    ghost.className = 'files-drag-ghost'
    const name = document.createElement('span')
    name.className = 'files-drag-name'
    name.textContent = count === 1 ? item.name : t('files.drag.items', { count, total: new Intl.NumberFormat(lang).format(count) })
    const mode = document.createElement('span')
    mode.className = 'files-drag-mode'
    mode.hidden = true
    ghost.append(name, mode)
    document.body.append(ghost)
    d.ghost = ghost
    const onKey = (ev: globalThis.KeyboardEvent) => {
      if (ev.key !== 'Escape') return
      ev.preventDefault()
      endDrag(false)
    }
    const onBlur = () => endDrag(false)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('blur', onBlur)
    // 목록 위·아래 가장자리에 있으면 스크롤한다(큰 폴더에서 아래쪽 폴더에 놓을 수 있게).
    const tick = () => {
      const el = opts.scrollRef.current
      if (el && dragRef.current === d) {
        const r = el.getBoundingClientRect()
        let dy = 0
        if (d.lastX >= r.left && d.lastX <= r.right) {
          if (d.lastY < r.top + DRAG_EDGE && d.lastY > r.top - DRAG_EDGE) dy = -Math.ceil((r.top + DRAG_EDGE - d.lastY) / 3)
          else if (d.lastY > r.bottom - DRAG_EDGE && d.lastY < r.bottom + DRAG_EDGE) dy = Math.ceil((d.lastY - r.bottom + DRAG_EDGE) / 3)
        }
        if (dy !== 0) {
          el.scrollTop += dy
          hitTest(d)
        }
        d.raf = requestAnimationFrame(tick)
      }
    }
    d.raf = requestAnimationFrame(tick)
    d.cleanup = () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('blur', onBlur)
      if (d.raf !== undefined) cancelAnimationFrame(d.raf)
      d.target?.classList.remove(DROP_TARGET)
      d.ghost?.remove()
    }
    moveDrag(d, e.clientX, e.clientY)
  }

  const moveDrag = (d: Drag, x: number, y: number) => {
    d.lastX = x
    d.lastY = y
    if (d.ghost) d.ghost.style.transform = `translate(${x + 14}px, ${y + 12}px)`
    hitTest(d)
  }

  // endDrag는 끌기를 끝낸다. drop이면 놓은 곳으로 옮긴다.
  const endDrag = (drop: boolean) => {
    const d = dragRef.current
    dragRef.current = null
    if (!d?.started) return
    d.cleanup()
    suppressClick.current = true
    if (drop && d.targetPath) optsRef.current.onDrop(d.sel, d.targetPath)
  }
  const endDragRef = useRef(endDrag)
  useLayoutEffect(() => {
    endDragRef.current = endDrag
  })
  useEffect(() => () => endDragRef.current(false), [])

  const pressStart = (e: PointerEvent<HTMLDivElement>) => {
    if (!opts.canDrag || e.button !== 0 || e.pointerType === 'touch' || e.shiftKey || e.ctrlKey || e.metaKey) return
    const i = rowIndexOf(e.target)
    const item = i === null ? undefined : opts.itemAt(i)
    if (i === null || !item?.movable) return
    dragRef.current = {
      pointerId: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      index: i,
      started: false,
      sel: NO_SELECTION,
      folders: [],
      ghost: null,
      mode: null,
      target: null,
      targetPath: null,
      lastX: e.clientX,
      lastY: e.clientY,
      raf: undefined,
      cleanup: () => {},
    }
  }
  const pressMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current
    if (!d || d.pointerId !== e.pointerId) return
    if (d.started) moveDrag(d, e.clientX, e.clientY)
    else if (Math.hypot(e.clientX - d.x, e.clientY - d.y) >= DRAG_THRESHOLD) startDrag(d, e)
  }
  const pressEnd = (e: PointerEvent<HTMLDivElement>, drop: boolean) => {
    if (dragRef.current?.pointerId !== e.pointerId) return
    if (dragRef.current.started) endDrag(drop)
    else dragRef.current = null
  }

  return {
    // drag는 스크롤 영역에 붙이는 포인터 처리다. 메뉴의 처리 뒤에 부른다.
    drag: {
      onPointerDown: (e: PointerEvent<HTMLDivElement>) => {
        suppressClick.current = false
        pressStart(e)
      },
      onPointerMove: pressMove,
      onPointerUp: (e: PointerEvent<HTMLDivElement>) => pressEnd(e, true),
      onPointerCancel: (e: PointerEvent<HTMLDivElement>) => pressEnd(e, false),
      onLostPointerCapture: (e: PointerEvent<HTMLDivElement>) => pressEnd(e, false),
    },
    // consumeClick은 끌기를 끝낸 뒤 따라오는 click인지다(참이면 그 click을 무시한다).
    consumeClick,
  }
}
