// 내장 애드온의 표(시스템 정보, 컨테이너 관리자, 디스크 용량 분석). 열 정의(너비, 정렬, 좁을 때 숨길 기준)를 받아
// 머리글과 열 너비를 그린다. 본문은 쓰는 쪽이 <tr> 안에 Cell을 늘어놓아 그린다. Cell은 열 정의에 따라 숨고 정렬된다.
//
// 스크롤하는 바깥 요소는 쓰는 쪽이 두며, 표는 그 요소의 너비를 재서 열을 숨기고 나눈다. 바꾼 열 너비는 표 id로
// 사용자별로 저장한다(tableWidthsStore.ts). 모양은 common.css의 .data-table이다.
import { type ComponentProps, type KeyboardEvent, type PointerEvent, type ReactNode, createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { type ColumnSize, type ColumnWidths, canResize, changedWidths, fitColumns, minOf, resizeColumns, visibleColumns, withoutWidths } from './tableLayout'
import { useTableWidthsStore } from './tableWidthsStore'

export interface Column<K extends string = string> extends ColumnSize {
  label: string
  // header는 이름 대신 머리글에 그릴 내용이다(모두 고르기 상자).
  header?: ReactNode
  // hideLabel이면 이름을 화면 읽기 프로그램에만 알린다.
  hideLabel?: boolean
  // align이 end면 숫자처럼 오른쪽에 맞춘다.
  align?: 'end'
  // sortKey가 있으면 머리글을 눌러 정렬한다.
  sortKey?: K
}

export interface Sort<K extends string = string> {
  key: K
  dir: 'asc' | 'desc'
}

interface Props<K extends string> extends Omit<ComponentProps<'table'>, 'children'> {
  // id는 열 너비를 저장하는 이름이다(<애드온 id>.<표>).
  id: string
  columns: readonly Column<K>[]
  sort?: Sort<K>
  // onSort는 누른 열이다. 다음 방향은 쓰는 쪽이 정한다.
  onSort?: (key: K) => void
  // onColumns는 보이는 열이 바뀌면 부른다(보이지 않는 값의 요청을 멈출 때).
  onColumns?: (ids: readonly string[]) => void
  children: ReactNode
}

interface Layout {
  count: number
  // ends는 보이는 열의 정렬이다. 숨긴 열은 없다.
  ends: ReadonlyMap<string, boolean>
}

const LayoutContext = createContext<Layout>({ count: 1, ends: new Map() })

// layoutOf는 보이는 열과 정렬만 담은 값이다. 같은 열이면 같은 값을 돌려주어, 너비를 바꾸는 동안 칸을 다시 그리지 않는다.
const layouts = new Map<string, Layout>()
function layoutOf(shown: readonly Column[]): Layout {
  const key = shown.map((c) => `${c.id}:${c.align ?? ''}`).join(' ')
  let layout = layouts.get(key)
  if (!layout) {
    layout = { count: shown.length, ends: new Map(shown.map((c) => [c.id, c.align === 'end'])) }
    layouts.set(key, layout)
  }
  return layout
}

// STEP은 방향키 한 번에 옮기는 너비다.
const STEP = 16
const NONE: ColumnWidths = {}

export function DataTable<K extends string>({ id, columns, sort, onSort, onColumns, className, children, ...rest }: Props<K>) {
  const { t } = useTranslation()
  const ref = useRef<HTMLTableElement>(null)
  // area는 바깥 요소의 너비(스크롤 막대 포함), space는 표가 쓸 수 있는 너비다. 열을 숨기는 기준에 스크롤 막대를 넣어,
  // 막대가 생기고 사라지며 열이 깜빡이지 않게 한다.
  const [size, setSize] = useState({ area: 0, space: 0 })
  const stored = useTableWidthsStore((s) => s.tables[id]) ?? NONE
  // drag는 끄는 중의 너비다. 놓을 때 저장한다.
  const [drag, setDrag] = useState<{ index: number; before: readonly number[]; widths: readonly number[] } | null>(null)
  const start = useRef<{ pointerId: number; x: number } | null>(null)

  useEffect(() => {
    const s = useTableWidthsStore.getState()
    if (s.status === 'idle' || s.status === 'error') void s.load()
  }, [])

  useLayoutEffect(() => {
    const box = ref.current?.parentElement
    if (!box) return
    const measure = () => {
      // 최소화한 창처럼 그려지지 않을 때는 마지막 값을 쓴다.
      if (box.offsetWidth === 0) return
      const css = getComputedStyle(box)
      const next = { area: box.offsetWidth, space: box.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight) }
      setSize((s) => (s.area === next.area && s.space === next.space ? s : next))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(box)
    return () => observer.disconnect()
  }, [])

  const shown = visibleColumns(columns, size.area)
  const layout = layoutOf(shown)
  useEffect(() => {
    onColumns?.([...layout.ends.keys()])
  }, [layout, onColumns])

  const fitted = fitColumns(shown, stored, size.space)
  const widths = drag && drag.widths.length === shown.length ? drag.widths : fitted
  const save = (before: readonly number[], after: readonly number[]) => {
    const next = changedWidths(shown, stored, before, after)
    if (next !== stored) useTableWidthsStore.getState().set(id, next)
  }

  const handlers = (index: number) => ({
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      if (e.button !== 0) return
      // 끄는 동안 텍스트 선택이 시작되지 않게 한다. 포커스는 직접 옮긴다(방향키로 이어서 조절).
      e.preventDefault()
      e.currentTarget.focus({ preventScroll: true })
      e.currentTarget.setPointerCapture(e.pointerId)
      start.current = { pointerId: e.pointerId, x: e.clientX }
      setDrag({ index, before: fitted, widths: fitted })
    },
    onPointerMove: (e: PointerEvent<HTMLElement>) => {
      const s = start.current
      if (!s || s.pointerId !== e.pointerId || !drag) return
      setDrag({ ...drag, widths: resizeColumns(shown, drag.before, index, e.clientX - s.x) })
    },
    onPointerUp: (e: PointerEvent<HTMLElement>) => {
      const s = start.current
      if (!s || s.pointerId !== e.pointerId) return
      start.current = null
      // 마지막 움직임이 아직 그려지지 않았을 수 있으므로 놓은 자리로 다시 계산한다.
      if (drag && drag.before.length === shown.length) save(drag.before, resizeColumns(shown, drag.before, index, e.clientX - s.x))
      setDrag(null)
    },
    onPointerCancel: () => {
      start.current = null
      setDrag(null)
    },
    onLostPointerCapture: () => {
      if (!start.current) return
      start.current = null
      setDrag(null)
    },
    onDoubleClick: () => useTableWidthsStore.getState().set(id, withoutWidths(shown, stored, index)),
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
      const dx = e.key === 'ArrowRight' ? STEP : e.key === 'ArrowLeft' ? -STEP : 0
      if (e.key === 'Escape' && drag) {
        start.current = null
        setDrag(null)
      } else if (e.key === 'Enter') useTableWidthsStore.getState().set(id, withoutWidths(shown, stored, index))
      else if (dx && !drag) save(fitted, resizeColumns(shown, fitted, index, dx))
      else return
      e.preventDefault()
      e.stopPropagation()
    },
  })

  return (
    <LayoutContext value={layout}>
      <table
        {...rest}
        ref={ref}
        className={className ? `data-table ${className}` : 'data-table'}
        // 열의 최소 너비를 더해도 모자랄 때만 표가 영역보다 넓어진다.
        style={{ minWidth: size.space > 0 ? shown.reduce((sum, c, i) => sum + (c.flex ? minOf(c) : widths[i]), 0) : undefined }}
      >
        <colgroup>
          {/* flex 열은 너비를 주지 않아 남는 너비를 쓴다. 창 크기를 바꾸는 동안 다시 그리지 않아도 맞는다. */}
          {shown.map((c, i) => (
            <col key={c.id} style={c.flex ? undefined : { width: widths[i] }} />
          ))}
        </colgroup>
        <thead>
          <tr>
            {shown.map((c, i) => {
              const active = sort !== undefined && c.sortKey === sort.key
              const label = c.hideLabel ? <span className="data-table-hidden">{c.label}</span> : (
                <span className="data-table-label" title={c.label}>
                  {c.label}
                </span>
              )
              return (
                <th
                  key={c.id}
                  scope="col"
                  className={c.align === 'end' ? 'end' : undefined}
                  // 손잡이가 다음 열에 걸치므로 앞 열이 위에 온다.
                  style={{ zIndex: shown.length - i }}
                  aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                >
                  {c.sortKey !== undefined && onSort ? (
                    <button type="button" className={active ? 'data-table-head sorted' : 'data-table-head'} onClick={() => c.sortKey !== undefined && onSort(c.sortKey)}>
                      {label}
                      {active && <span className={`data-table-sort ${sort.dir}`} aria-hidden="true" />}
                    </button>
                  ) : (
                    <div className="data-table-head">{c.header ?? label}</div>
                  )}
                  {canResize(shown, i) && (
                    <div
                      role="separator"
                      aria-orientation="vertical"
                      aria-label={t('table.resize', { column: c.label })}
                      aria-valuenow={Math.round(widths[i])}
                      aria-valuemin={minOf(c)}
                      title={t('table.resizeHint')}
                      tabIndex={0}
                      className={drag?.index === i ? 'data-table-grip dragging' : 'data-table-grip'}
                      {...handlers(i)}
                    />
                  )}
                </th>
              )
            })}
          </tr>
        </thead>
        {children}
      </table>
    </LayoutContext>
  )
}

interface CellProps extends ComponentProps<'td'> {
  // col은 열 id다. full이면 보이는 열을 모두 쓴다.
  col?: string
  full?: boolean
  // head면 행의 머리글(th scope="row")이다.
  head?: boolean
}

// Cell은 본문 칸이다. 숨긴 열의 칸은 그리지 않는다.
export function Cell({ col, full = false, head = false, className, ...rest }: CellProps) {
  const { count, ends } = useContext(LayoutContext)
  const end = col === undefined ? false : ends.get(col)
  if (end === undefined) return null
  const cls = [end ? 'end' : '', className ?? ''].filter(Boolean).join(' ') || undefined
  const props = { ...rest, className: cls, colSpan: full ? count : undefined }
  return head ? <th scope="row" {...props} /> : <td {...props} />
}
