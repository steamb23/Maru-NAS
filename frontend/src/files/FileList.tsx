// 파일 탐색기의 자세히 목록과 아이콘 보기. 보이는 줄(아이콘 보기는 칸의 행)만 그리고(virtual.ts), 정렬·찾기를 적용한
// 보기에서 보이는 범위를 PAGE_SIZE줄씩 받아 둔다(pageCache.ts). 두 보기는 데이터·고르기·끌기를 함께 쓰고 배치와 그리기만 다르다. 아직 받지 않은 줄은 자리 표시로 그린다. 스크롤하는 동안 위치 말풍선을 보인다.
// 여러 줄을 고를 수 있고(selection.ts), 고른 줄을 마우스·펜으로 끌어 다른 폴더(data-drop-path가 있는 줄·경로·사이드바,
// 다른 탐색기 창의 목록 포함)에 놓으면 옮긴다(다른 디스크면 복사한다, 창이 dropMode로 정한다).
import {
  type KeyboardEvent,
  type MouseEvent,
  type Ref,
  type UIEvent,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError, fetchListingRange } from '../api/client'
import type { FileItem, FilesListing } from '../api/types.gen'
import { formatBytes, formatDateTime } from '../addons/common/format'
import { useLanguage } from '../i18n'
import { IconImage } from '../icons/IconImage'
import type { ContextMenuItem } from '../shell/contextMenu'
import { useContextMenuTrigger } from '../shell/useContextMenuTrigger'
import type { DropMode } from './copyJobs'
import { KIND_KEYS, isFolderLike, kindIcon, kindOf } from './kinds'
import { PAGE_SIZE, PageCache } from './pageCache'
import { joinPath } from './paths'
import {
  NO_SELECTION,
  type Selection,
  extendTo,
  isSelected,
  selectAll,
  selectOne,
  selectedCount,
  toggleAt,
} from './selection'
import { rowIndexOf, useRowDrag } from './useRowDrag'
import type { FilesLayout } from './viewPrefs'
import { GRID_PAD, gridOf, indexAt, itemRange, layout, moveKey, rowsOf, scrollToShow } from './virtual'

export type SortKey = 'name' | 'mtime' | 'size'

export interface View {
  sort: SortKey
  desc: boolean
  query: string
}

// FileListHandle은 창이 목록에 시키는 일이다.
export interface FileListHandle {
  // items는 고른 자리의 항목이다(앞에서부터). 받지 않은 줄은 이름만 받아 채운다(정보 없이 state가 pending).
  items: (sel: Selection) => Promise<FileItem[]>
  // reveal은 index 줄이 보이게 스크롤한다.
  reveal: (index: number) => void
}

interface Props {
  listing: FilesListing
  view: View
  // mode는 보기 모양이다(자세히 목록, 아이콘 보기).
  mode: FilesLayout
  active: boolean
  selection: Selection
  // onSelection은 고르기가 바뀔 때다. item은 위치(focus) 줄의 항목이다(받지 않았으면 null).
  onSelection: (sel: Selection, item: FileItem | null) => void
  // onOpen은 두 번 누르기·Enter다(폴더면 들어가고 파일이면 정보 패널).
  onOpen: (item: FileItem) => void
  onUp: () => void
  onSort: (key: SortKey) => void
  onTotal: (total: number) => void
  // onExpired는 목록이 서버에서 사라졌을 때(410), onSortPending은 날짜·크기순 정보가 모자랄 때(409)다.
  onExpired: () => void
  onSortPending: () => void
  onError: (err: unknown) => void
  // menuItems는 줄(item)이나 빈 곳(null)의 메뉴다. sel은 메뉴를 연 뒤의 고르기다(고르지 않은 줄을 누르면 그 줄 하나).
  menuItems: (item: FileItem | null, sel: Selection) => readonly ContextMenuItem[]
  // onRename·onDelete는 F2·Delete 키다(지금 고르기에 한다). Shift+Delete는 permanent(휴지통을 거치지 않음)다.
  onRename: () => void
  onDelete: (permanent: boolean) => void
  // canDrag면 고른 줄을 끌 수 있다. dropMode는 놓을 곳(data-drop-path)에서 할 일이고 null이면 놓을 수 없다(이 폴더에 쓸
  // 수 없으면 같은 디스크로는 옮기지 못한다). onMove는 놓은 곳의 경로다.
  canDrag: boolean
  dropMode: (target: string) => DropMode | null
  onMove: (sel: Selection, target: string) => void
  // focusOnMount면 처음 그릴 때 목록에 포커스한다(키보드로 폴더에 들어간 뒤). 한 뒤 onFocused를 부른다.
  focusOnMount?: boolean
  onFocused?: () => void
  ref?: Ref<FileListHandle>
}

// MAX_PARALLEL은 동시에 받는 페이지 수다(도우미의 사용자당 동시 연산 4개 안).
const MAX_PARALLEL = 2
// FETCH_DELAY_MS는 스크롤이 멈춘 뒤 범위를 받기까지 기다리는 시간이다(빠르게 지나가는 범위는 받지 않는다).
const FETCH_DELAY_MS = 90
// BUBBLE_MIN은 위치 말풍선을 보이는 최소 항목 수, BUBBLE_HIDE_MS는 스크롤이 멈춘 뒤 말풍선을 숨기기까지의 시간이다.
const BUBBLE_MIN = 300
const BUBBLE_HIDE_MS = 900
// NAMES_LIMIT는 고른 줄의 이름만 한 번에 받는 수다(백엔드 filesNamesLimit).
const NAMES_LIMIT = 2000

const COLUMNS: readonly { key: SortKey | 'kind'; labelKey: 'files.columns.name' | 'files.columns.modified' | 'files.columns.size' | 'files.columns.kind' }[] = [
  { key: 'name', labelKey: 'files.columns.name' },
  { key: 'mtime', labelKey: 'files.columns.modified' },
  { key: 'size', labelKey: 'files.columns.size' },
  { key: 'kind', labelKey: 'files.columns.kind' },
]

interface CacheState {
  key: string
  pages: PageCache<FileItem>
  total: number | null
  // names는 위치 말풍선용 이름만 받은 페이지다(정보 없이 가볍다).
  names: PageCache<string>
}

export function FileList(props: Props) {
  const { listing, view, mode, active, selection, ref } = props
  const selected = selection.focus
  const { t } = useTranslation()
  const lang = useLanguage()
  const baseId = useId()
  const scrollRef = useRef<HTMLDivElement>(null)
  const [viewHeight, setViewHeight] = useState(0)
  const [viewWidth, setViewWidth] = useState(0)
  const [scrollTop, setScrollTop] = useState(0)
  const [, setVersion] = useState(0)
  const bump = useCallback(() => setVersion((v) => v + 1), [])
  const [bubble, setBubble] = useState(false)
  const bubbleTimer = useRef<number | undefined>(undefined)
  const propsRef = useRef(props)
  useLayoutEffect(() => {
    propsRef.current = props
  })

  const key = `${listing.id}|${view.sort}|${view.desc ? 'd' : 'a'}|${view.query}`
  // 보기마다 캐시 하나다. 받은 페이지는 이 객체에 쌓고 bump로 다시 그린다. 보기가 바뀌면 이전 보기의 요청을 끊는다.
  const cache = useMemo<CacheState>(
    () => ({
      key,
      pages: new PageCache<FileItem>(),
      // 찾기가 없으면 목록 전체 수를 바로 안다.
      total: view.query ? null : listing.total,
      names: new PageCache<string>(PAGE_SIZE, 20),
    }),
    // key가 목록·정렬·방향·찾기어를 모두 담는다.
    [key, view.query, listing.total],
  )
  // 요청을 끊는 컨트롤러는 마운트마다 새로 둔다(개발 모드 StrictMode가 정리를 한 번 더 불러도 끊긴 채 남지 않게).
  const abortRef = useRef<AbortController | null>(null)
  useEffect(() => {
    const ctl = new AbortController()
    abortRef.current = ctl
    return () => ctl.abort()
  }, [cache])

  // 다른 폴더·정렬·찾기로 바뀌면 맨 위로 올린다. 같은 폴더를 다시 받은 경우(만료 뒤 다시 열기, 올린 뒤 새로 고침)는
  // 위치를 둔다.
  const scrollKey = `${listing.path}|${view.sort}|${view.desc ? 'd' : 'a'}|${view.query}`
  const prevScrollKey = useRef(scrollKey)
  useLayoutEffect(() => {
    if (prevScrollKey.current === scrollKey) return
    prevScrollKey.current = scrollKey
    scrollRef.current?.scrollTo({ top: 0 })
    setScrollTop(0)
  }, [scrollKey])

  const { focusOnMount, onFocused } = props
  useEffect(() => {
    if (!focusOnMount) return
    scrollRef.current?.focus()
    onFocused?.()
  }, [focusOnMount, onFocused])

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const measure = () => {
      setViewHeight(el.clientHeight)
      setViewWidth(el.clientWidth)
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const total = cache.total ?? 0
  const { onTotal } = props
  useEffect(() => {
    if (cache.total !== null) onTotal(cache.total)
  }, [cache.total, onTotal])

  // 아이콘 보기는 칸을 행으로 묶어 행 단위로 가상 스크롤한다. 목록 보기는 한 행에 한 칸이다.
  const grid = gridOf(mode, viewWidth)
  const rowCount = rowsOf(total, grid.cols)
  const lay = layout(rowCount, scrollTop, viewHeight, grid.rowHeight)
  const range = itemRange(lay, grid.cols, total)
  // 찾기 결과 수를 모르면 첫 페이지부터 받는다.
  const first = cache.total === null ? 0 : range.first
  const last = cache.total === null ? PAGE_SIZE : range.last

  // 보이는 범위에서 빠진 페이지를 받는다. 스크롤이 멈출 때까지 조금 기다린다.
  useEffect(() => {
    if (!active) return
    const c = cache
    c.pages.touch(first, last)
    const timer = window.setTimeout(() => {
      const signal = abortRef.current?.signal
      if (!signal || signal.aborted) return
      const missing = c.pages.missing(first, last).slice(0, MAX_PARALLEL)
      for (const page of missing) {
        c.pages.start(page)
        fetchListingRange(
          listing.id,
          { offset: page * PAGE_SIZE, limit: PAGE_SIZE, sort: view.sort, desc: view.desc, query: view.query },
          signal,
        ).then(
          (res) => {
            if (signal.aborted) return
            c.pages.put(page, res.items)
            c.total = res.total
            bump()
          },
          (err: unknown) => {
            c.pages.fail(page)
            if (signal.aborted) return
            const p = propsRef.current
            if (err instanceof ApiError && err.code === 'listing_expired') p.onExpired()
            else if (err instanceof ApiError && err.code === 'sort_pending') p.onSortPending()
            else p.onError(err)
          },
        )
      }
    }, FETCH_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [active, first, last, listing.id, view.sort, view.desc, view.query, bump, cache])

  // 위치 말풍선의 이름: 받은 줄이 없으면 이름만 가볍게 받는다.
  const bubbleIndex = Math.min(Math.max(0, total - 1), indexAt(rowCount, scrollTop, viewHeight, grid.rowHeight) * grid.cols)
  const bubbleName = cache.pages.get(bubbleIndex)?.name ?? cache.names.get(bubbleIndex)
  useEffect(() => {
    if (!bubble || bubbleName !== undefined || total < BUBBLE_MIN) return
    const c = cache
    const page = Math.floor(bubbleIndex / PAGE_SIZE)
    if (c.names.missing(page * PAGE_SIZE, page * PAGE_SIZE + 1).length === 0) return
    const timer = window.setTimeout(() => {
      const signal = abortRef.current?.signal
      if (!signal || signal.aborted) return
      c.names.start(page)
      fetchListingRange(
        listing.id,
        { offset: page * PAGE_SIZE, limit: PAGE_SIZE, sort: view.sort, desc: view.desc, query: view.query, namesOnly: true },
        signal,
      ).then(
        (res) => {
          if (signal.aborted) return
          c.names.put(
            page,
            res.items.map((i) => i.name),
          )
          bump()
        },
        () => c.names.fail(page),
      )
    }, 50)
    return () => window.clearTimeout(timer)
  }, [bubble, bubbleIndex, bubbleName, total, listing.id, view.sort, view.desc, view.query, bump, cache])

  const raf = useRef<number | undefined>(undefined)
  const onScroll = (e: UIEvent<HTMLDivElement>) => {
    const top = e.currentTarget.scrollTop
    if (raf.current === undefined) {
      raf.current = requestAnimationFrame(() => {
        raf.current = undefined
        setScrollTop(scrollRef.current?.scrollTop ?? top)
      })
    }
    if (total >= BUBBLE_MIN) {
      setBubble(true)
      window.clearTimeout(bubbleTimer.current)
      bubbleTimer.current = window.setTimeout(() => setBubble(false), BUBBLE_HIDE_MS)
    }
  }
  useEffect(
    () => () => {
      window.clearTimeout(bubbleTimer.current)
      if (raf.current !== undefined) cancelAnimationFrame(raf.current)
    },
    [],
  )

  // choose는 고르기를 바꾼다. 위치 줄의 항목을 함께 알린다.
  const choose = (sel: Selection) => {
    props.onSelection(sel, sel.focus === null ? null : (cache.pages.get(sel.focus) ?? null))
  }

  const reveal = (i: number) => {
    const el = scrollRef.current
    if (!el) return
    const next = scrollToShow(Math.floor(i / grid.cols), rowCount, el.scrollTop, el.clientHeight, grid.rowHeight)
    if (next !== el.scrollTop) el.scrollTop = next
  }

  // select는 index 줄로 옮겨 고르고(extend면 기준부터 넓히고) 보이게 스크롤한다.
  const select = (index: number, extend: boolean) => {
    const i = Math.min(Math.max(0, index), total - 1)
    if (i < 0) return
    choose(extend ? extendTo(selection, i) : selectOne(i))
    reveal(i)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const pageRows = Math.max(1, Math.floor(viewHeight / grid.rowHeight) - 1)
    const mod = e.ctrlKey || e.metaKey
    const to = moveKey(e.key, selected ?? -1, grid.cols, total, pageRows)
    if (to !== null) {
      select(to, e.shiftKey)
      e.preventDefault()
      return
    }
    switch (e.key) {
      case 'a':
      case 'A':
        if (!mod) return
        choose(selectAll(selection, total))
        break
      case 'Enter': {
        const item = selected !== null ? cache.pages.get(selected) : undefined
        if (item) props.onOpen(item)
        break
      }
      case 'Backspace':
        props.onUp()
        break
      case 'F2':
        props.onRename()
        break
      case 'Delete':
        props.onDelete(e.shiftKey)
        break
      case 'Escape':
        if (selectedCount(selection) === 0) return
        choose(NO_SELECTION)
        break
      default:
        return
    }
    e.preventDefault()
  }

  // resolveItems는 고른 자리의 항목이다. 받은 줄은 그대로 쓰고, 빠진 구간은 이름만 NAMES_LIMIT개씩 받는다.
  const resolveItems = async (sel: Selection): Promise<FileItem[]> => {
    const c = cache
    const out: FileItem[] = []
    for (const span of sel.spans) {
      for (let start = span.start; start < span.end; start += NAMES_LIMIT) {
        const end = Math.min(span.end, start + NAMES_LIMIT)
        const chunk: FileItem[] = []
        for (let i = start; i < end; i++) {
          const it = c.pages.get(i)
          if (!it) break
          chunk.push(it)
        }
        if (chunk.length === end - start) {
          out.push(...chunk)
          continue
        }
        const res = await fetchListingRange(listing.id, {
          offset: start,
          limit: end - start,
          sort: view.sort,
          desc: view.desc,
          query: view.query,
          namesOnly: true,
        })
        res.items.forEach((it, k) => out.push(c.pages.get(start + k) ?? it))
      }
    }
    return out
  }
  useImperativeHandle(ref, () => ({ items: resolveItems, reveal }))
  const revealRef = useRef(reveal)
  useLayoutEffect(() => {
    revealRef.current = reveal
  })
  // 보기 모양을 바꾸면 위치 칸이 보이게 둔다(행 높이·칸 수가 바뀌어 스크롤 위치가 다른 항목을 가리킨다).
  const prevMode = useRef(mode)
  useLayoutEffect(() => {
    if (prevMode.current === mode) return
    prevMode.current = mode
    if (selected !== null) revealRef.current(selected)
  }, [mode, selected])

  // 메뉴를 연 줄. 우클릭·길게 누르기는 누른 줄, 키보드(메뉴 키)는 고른 줄이다.
  const menuIndex = useRef<number | null>(null)
  const menu = useContextMenuTrigger({
    items: () => {
      const i = menuIndex.current
      if (i === null) return props.menuItems(null, selection)
      const item = cache.pages.get(i)
      if (!item) return []
      const sel = isSelected(selection, i) ? { ...selection, focus: i } : selectOne(i)
      choose(sel)
      return props.menuItems(item, sel)
    },
  })

  const { drag, consumeClick } = useRowDrag({
    scrollRef,
    canDrag: props.canDrag,
    selection,
    itemAt: (i) => {
      const item = cache.pages.get(i)
      return item && { name: item.name, path: joinPath(listing.path, item.name), folder: isFolderLike(item), movable: !item.badName && item.state !== 'gone' }
    },
    onStart: (sel) => {
      // 항목 없이 알려 정보 패널을 열지 않는다(끄는 도중 목록 폭이 바뀌면 놓을 곳이 움직인다).
      if (sel !== selection) props.onSelection(sel, null)
    },
    dropMode: (target) => (target === listing.path ? null : props.dropMode(target)),
    onDrop: (sel, target) => props.onMove(sel, target),
    cancelLongPress: menu.cancelLongPress,
  })
  const isGrid = mode === 'grid'
  // place는 i번째 칸의 자리다. 목록 보기는 줄(좌우는 CSS), 아이콘 보기는 행 안의 칸이다.
  const place = (i: number) => {
    const row = Math.floor(i / grid.cols)
    const top = lay.top + (row - lay.first) * grid.rowHeight
    return isGrid ? { top, left: GRID_PAD + (i % grid.cols) * grid.tileWidth, width: grid.tileWidth } : { top }
  }
  const rows = []
  for (let i = range.first; i < range.last; i++) {
    const item = cache.pages.get(i)
    const style = place(i)
    const isSel = isSelected(selection, i)
    if (!item) {
      rows.push(
        isGrid ? (
          <div key={i} className="files-tile skeleton" role="option" aria-selected={false} aria-busy="true" style={style}>
            <span className="files-skel tile-icon" />
            <span className="files-skel name" style={{ width: `${40 + ((i * 37) % 30)}%` }} />
          </div>
        ) : (
          <div key={i} className="files-row skeleton" role="row" aria-rowindex={i + 2} aria-busy="true" style={style}>
            <span className="files-skel icon" />
            <span className="files-skel name" style={{ width: `${40 + ((i * 37) % 30)}%` }} />
          </div>
        ),
      )
      continue
    }
    const kind = kindOf(item)
    const pending = item.state === 'pending'
    const gone = item.state === 'gone'
    const droppable = isFolderLike(item) && !item.locked && !gone && !item.badName
    const common = {
      id: `${baseId}-r${i}`,
      'data-index': i,
      'data-drop-path': droppable ? joinPath(listing.path, item.name) : undefined,
      'aria-selected': isSel,
      style,
      onClick: (e: MouseEvent<HTMLDivElement>) => {
        if (menu.openedByPress() || consumeClick()) return
        const mod = e.ctrlKey || e.metaKey
        if (e.shiftKey) choose(extendTo(selection, i, mod))
        else if (mod) choose(toggleAt(selection, i))
        else choose(selectOne(i))
        if (e.detail === 2 && !e.shiftKey && !mod) props.onOpen(item)
      },
    }
    const stateClass = [isSel && 'selected', i === selected && 'current', (item.locked || gone || item.badName) && 'dim']
    const icon = (size: number) => (
      <span className="files-icon">
        <IconImage name={kindIcon(kind)} size={size} />
        {item.locked && (
          <span className="files-lock" title={t('files.kinds.locked')}>
            <IconImage name="system-lock-screen-symbolic" size={size > 20 ? 12 : 9} />
          </span>
        )}
      </span>
    )
    if (isGrid) {
      rows.push(
        <div
          key={i}
          {...common}
          className={['files-tile', ...stateClass].filter(Boolean).join(' ')}
          role="option"
          aria-setsize={total}
          aria-posinset={i + 1}
          title={item.name}
        >
          {icon(48)}
          <span className="files-tile-name">{item.name}</span>
        </div>,
      )
      continue
    }
    rows.push(
      <div key={i} {...common} className={['files-row', ...stateClass].filter(Boolean).join(' ')} role="row" aria-rowindex={i + 2}>
        <span className="files-cell name" role="gridcell">
          {icon(20)}
          <span className="files-name">{item.name}</span>
        </span>
        <span className="files-cell date" role="gridcell">
          {item.modTime ? formatDateTime(new Date(item.modTime).toISOString(), lang) : ''}
        </span>
        <span className="files-cell size" role="gridcell">
          {item.type === 'file' && item.state === 'ok' ? formatBytes(item.size ?? 0, lang) : ''}
        </span>
        <span className="files-cell kind" role="gridcell">
          {pending && item.type === 'unknown' ? '' : t(KIND_KEYS[kind])}
        </span>
      </div>,
    )
  }

  const sortLabel = (k: SortKey | 'kind'): 'ascending' | 'descending' | undefined =>
    k === view.sort ? (view.desc ? 'descending' : 'ascending') : undefined
  const maxTop = Math.max(1, lay.scrollHeight - viewHeight)
  const bubbleTop = Math.min(Math.max(0, (scrollTop / maxTop) * (viewHeight - 48)), Math.max(0, viewHeight - 48))
  const activeId = selected !== null && selected >= range.first && selected < range.last ? `${baseId}-r${selected}` : undefined

  return (
    <div
      className={isGrid ? 'files-list grid' : 'files-list'}
      role={isGrid ? 'listbox' : 'grid'}
      aria-label={t('files.list.label')}
      aria-rowcount={isGrid ? undefined : total + 1}
      aria-multiselectable="true"
      // 다른 창에서 끌어 온 항목을 폴더 줄이 아닌 곳(빈 곳, 파일 줄)에 놓으면 이 폴더로 옮긴다.
      data-drop-path={listing.writable ? listing.path : undefined}
    >
      {!isGrid && (
        <div className="files-row header" role="row" aria-rowindex={1}>
          {COLUMNS.map((c) => (
            <span key={c.key} className={`files-cell ${c.key === 'mtime' ? 'date' : c.key}`} role="columnheader" aria-sort={sortLabel(c.key)}>
              {c.key === 'kind' ? (
                t(c.labelKey)
              ) : (
                <button type="button" className={c.key === view.sort ? 'sorted' : ''} onClick={() => props.onSort(c.key as SortKey)}>
                  {t(c.labelKey)}
                  {c.key === view.sort && <span className={`files-sort ${view.desc ? 'desc' : 'asc'}`} aria-hidden="true" />}
                </button>
              )}
            </span>
          ))}
        </div>
      )}
      <div
        ref={scrollRef}
        className="files-scroll"
        tabIndex={0}
        aria-activedescendant={activeId}
        onScroll={onScroll}
        onClick={(e) => {
          // 빈 곳을 누르면 고르기를 지운다.
          if (consumeClick() || menu.openedByPress() || rowIndexOf(e.target) !== null) return
          if (selectedCount(selection) > 0) choose(NO_SELECTION)
        }}
        onContextMenu={(e) => {
          menuIndex.current = rowIndexOf(e.target)
          menu.handlers.onContextMenu(e)
        }}
        onPointerDown={(e) => {
          menuIndex.current = rowIndexOf(e.target)
          menu.handlers.onPointerDown(e)
          drag.onPointerDown(e)
        }}
        onPointerMove={(e) => {
          menu.handlers.onPointerMove(e)
          drag.onPointerMove(e)
        }}
        onPointerUp={(e) => {
          menu.handlers.onPointerUp(e)
          drag.onPointerUp(e)
        }}
        onPointerCancel={(e) => {
          menu.handlers.onPointerCancel(e)
          drag.onPointerCancel(e)
        }}
        onLostPointerCapture={drag.onLostPointerCapture}
        onKeyDown={(e) => {
          menuIndex.current = selected
          menu.handlers.onKeyDown(e)
          if (!e.defaultPrevented) onKeyDown(e)
        }}
      >
        <div className="files-spacer" style={{ height: lay.scrollHeight }}>
          {rows}
        </div>
        {cache.total === 0 && (
          <p className="files-empty">{view.query ? t('files.list.noMatch', { query: view.query }) : t('files.list.empty')}</p>
        )}
      </div>
      {bubble && total >= BUBBLE_MIN && (
        <div className="files-bubble" role="status" style={{ top: bubbleTop + (isGrid ? 0 : 30) }}>
          <strong>{bubbleName ?? '…'}</strong>
          <span>
            {t('files.list.position', {
              index: new Intl.NumberFormat(lang).format(bubbleIndex + 1),
              total: new Intl.NumberFormat(lang).format(total),
            })}
          </span>
        </div>
      )}
    </div>
  )
}
