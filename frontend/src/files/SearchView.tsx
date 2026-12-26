// 파일 탐색기의 하위 폴더 검색 보기. 도구 막대 찾기 칸의 범위를 "하위 폴더 포함"으로 두고 Enter를 누르면 목록 대신
// 그린다. 권한 도우미가 폴더와 그 아래를 너비 우선으로 찾으며(searchFiles), 찾은 항목은 오는 대로 이름·위치·종류 열에
// 보인다(얕은 폴더의 항목이 먼저 온다). 폴더를 열면 그 폴더로 가고, 파일은 고르면 정보 패널, 두 번 누르면 미리보기다.
// 결과의 항목도 목록처럼 끌어서 옮기거나(useRowDrag.ts) 지운다. 작업과 확인은 창(FilesWindow)이 목록과 같은 길로 하고,
// 없어진 항목은 변경 알림(ops.ts)을 받아 결과에서 뺀다(다시 찾지 않는다).
import { type KeyboardEvent, type UIEvent, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError, type RequiredLevel, searchFiles } from '../api/client'
import type { FileItem, FilesSearchHit } from '../api/types.gen'
import { useLanguage } from '../i18n'
import { IconImage } from '../icons/IconImage'
import type { ContextMenuItem } from '../shell/contextMenu'
import { useContextMenuTrigger } from '../shell/useContextMenuTrigger'
import { type EntriesDrop, type Entry, byParent, without } from './entries'
import { InfoPane } from './InfoPane'
import { KIND_KEYS, type PreviewKind, isFolderLike, kindIcon, kindOf } from './kinds'
import { openMenuItems, resolveKind } from './openWith'
import { useOpenWithStore } from './openWithStore'
import { errorKey } from './messages'
import { onFilesChanged } from './ops'
import { type Root, baseName, dirName, folderLabel, locationLabel } from './paths'
import {
  NO_SELECTION,
  type Selection,
  extendTo,
  isSelected,
  selectAll,
  selectOne,
  selectedCount,
  selectedIndices,
  soleIndex,
  toggleAt,
} from './selection'
import { rowIndexOf, useRowDrag } from './useRowDrag'
import { ROW_HEIGHT, layout, moveKey, scrollToShow } from './virtual'

// Search는 지금 검색이다. seq는 같은 찾기어로 다시 찾을 때 바뀐다.
export interface Search {
  path: string
  query: string
  seq: number
}

interface Props {
  search: Search
  roots: readonly Root[]
  admin: boolean
  // followPrivileges면 OMV 공유 폴더 권한도 함께 따른다(정보 패널의 안내 문구).
  followPrivileges: boolean
  // onFolder는 폴더를 연다. onLocate는 항목이 든 폴더를 열고 그 항목을 고른다.
  onFolder: (path: string) => void
  onLocate: (path: string) => void
  onPreview: (path: string, name: string, kind: PreviewKind) => void
  // onChooseOpenWith는 그 이름의 확장자에 연결할 형식을 묻는다(연결을 불러오지 못했으면 없다).
  onChooseOpenWith?: (name: string) => void
  onDownload: (path: string, name: string) => void
  // onSecurity는 보안 확인이 필요할 때다(창이 확인한 뒤 다시 찾는다).
  onSecurity: (level?: RequiredLevel) => void
  // onRetry는 같은 찾기어로 다시 찾는다.
  onRetry: () => void
  // canWrite면 옮기고 지울 수 있다(다른 작업이 진행 중이 아님). writable은 그 폴더에서 옮기거나 지워 볼 수 있는지다.
  canWrite: boolean
  writable: (dir: string) => boolean
  // dropMode는 폴더 dirs에 든 항목을 target(data-drop-path)에 놓을 때 할 일이다. null이면 놓을 수 없다.
  dropMode: (dirs: readonly string[], target: string) => EntriesDrop | null
  onMove: (entries: readonly Entry[], target: string) => void
  onDelete: (entries: readonly Entry[], permanent: boolean) => void
  // onClose는 검색 결과에서 나간다(고른 항목이 없을 때의 Esc).
  onClose: () => void
}

type State = { key: string } & (
  | { status: 'running'; hits: FilesSearchHit[]; dirs: number; skipped: number }
  | { status: 'done'; hits: FilesSearchHit[]; dirs: number; skipped: number; truncated: boolean; stopped: boolean }
  | { status: 'error'; err: unknown; hits: FilesSearchHit[] }
)

// itemOf는 찾은 항목을 목록 항목 모양으로 바꾼다(종류·아이콘 계산과 열기에 쓴다). 링크 대상의 종류는 모른다.
const itemOf = (h: FilesSearchHit): FileItem => ({ name: baseName(h.path), type: h.type, state: 'ok' })

const NONE_GONE: ReadonlySet<string> = new Set()

export function SearchView(props: Props) {
  const { search, roots, admin, followPrivileges, onFolder, onLocate, onPreview, onChooseOpenWith, onDownload, onSecurity, onRetry, onClose } = props
  const { canWrite, writable, onMove, onDelete } = props
  const { t } = useTranslation()
  const lang = useLanguage()
  const baseId = useId()
  const key = `${search.seq}|${search.path}|${search.query}`
  const [result, setResult] = useState<State>({ key: '', status: 'running', hits: [], dirs: 0, skipped: 0 })
  const [sel, setSel] = useState<Selection>(NO_SELECTION)
  const [pane, setPane] = useState<string | null>(null)
  // gone은 찾은 뒤에 없어진(지우거나 옮기거나 이름을 바꾼) 경로다. 결과에서 그 경로와 아래를 뺀다.
  const [gone, setGone] = useState(NONE_GONE)
  const ctlRef = useRef<AbortController | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const [viewHeight, setViewHeight] = useState(0)
  const [scrollTop, setScrollTop] = useState(0)
  // onSecurity는 창이 렌더마다 새로 만든다. 검색은 key가 바뀔 때만 다시 하므로 마지막 함수를 둔다.
  const securityRef = useRef(onSecurity)
  useLayoutEffect(() => {
    securityRef.current = onSecurity
  })

  useEffect(() => {
    const ctl = new AbortController()
    ctlRef.current = ctl
    let hits: FilesSearchHit[] = []
    let dirs = 0
    let skipped = 0
    // 찾은 항목은 한 번에 여러 사건으로 오므로 그리기를 한 프레임에 묶는다.
    let raf: number | undefined
    const flush = () => {
      raf = undefined
      if (!ctl.signal.aborted) setResult({ key, status: 'running', hits, dirs, skipped })
    }
    searchFiles(
      search.path,
      search.query,
      (p) => {
        if (p.hits.length > 0) hits = [...hits, ...p.hits]
        dirs = p.dirs
        skipped = p.skipped
        raf ??= requestAnimationFrame(flush)
      },
      ctl.signal,
    ).then(
      (r) => {
        if (raf !== undefined) cancelAnimationFrame(raf)
        setResult({ key, status: 'done', hits, dirs: r.dirs, skipped: r.skipped ?? 0, truncated: r.truncated ?? false, stopped: false })
      },
      (err: unknown) => {
        if (raf !== undefined) cancelAnimationFrame(raf)
        // 중지 단추로 끊었으면 받은 결과를 남긴다.
        if (ctl.signal.aborted) {
          if (ctlRef.current === ctl && ctl.signal.reason === 'stop') {
            setResult({ key, status: 'done', hits, dirs, skipped, truncated: false, stopped: true })
          }
          return
        }
        if (err instanceof ApiError && err.code === 'security_required') {
          securityRef.current(err.required)
          return
        }
        if (err instanceof ApiError && err.status === 401) return
        setResult({ key, status: 'error', err, hits })
      },
    )
    return () => {
      if (raf !== undefined) cancelAnimationFrame(raf)
      ctl.abort()
    }
  }, [key, search.path, search.query])
  const state: State = result.key === key ? result : { key, status: 'running', hits: [], dirs: 0, skipped: 0 }
  // 새 검색이면 고르기와 정보 패널을 지운다(자리가 바뀐다).
  const [prevKey, setPrevKey] = useState(key)
  if (prevKey !== key) {
    setPrevKey(key)
    setSel(NO_SELECTION)
    setPane(null)
    setGone(NONE_GONE)
  }

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const measure = () => setViewHeight(el.clientHeight)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const found = state.hits
  const hits = useMemo(() => without(found, gone), [found, gone])
  // 이 창이나 다른 창이 항목을 지우거나 옮기면 결과에서 뺀다. 줄의 자리가 바뀌므로 고른 줄을 지운다.
  const viewRef = useRef({ hits, pane })
  useLayoutEffect(() => {
    viewRef.current = { hits, pane }
  })
  useEffect(
    () =>
      onFilesChanged((c) => {
        if (c.gone.length === 0) return
        setGone((g) => new Set([...g, ...c.gone]))
        const now = viewRef.current
        const paths = new Set(c.gone)
        if (without(now.hits, paths) !== now.hits) setSel(NO_SELECTION)
        if (now.pane && without([{ path: now.pane }], paths).length === 0) setPane(null)
      }),
    [],
  )
  const total = hits.length
  const lay = layout(total, scrollTop, viewHeight)
  const fmt = (n: number) => new Intl.NumberFormat(lang).format(n)
  const homeName = t('files.nav.home')

  const stop = () => ctlRef.current?.abort('stop')

  const open = (h: FilesSearchHit) => {
    const it = itemOf(h)
    if (isFolderLike(it)) {
      onFolder(h.path)
      return
    }
    const kind = resolveKind(it, useOpenWithStore.getState().rules)
    if (kind) onPreview(h.path, it.name, kind)
    else setPane(h.path)
  }

  const choose = (s: Selection) => {
    setSel(s)
    const one = soleIndex(s)
    const h = one === null ? null : hits[one]
    // 파일 하나를 고르면 정보 패널을 연다. 폴더는 고르기만 한다(목록과 같다).
    if (!h || isFolderLike(itemOf(h))) setPane(null)
    else setPane(h.path)
  }

  // entriesOf는 고른 줄의 작업 항목이다. 같은 이름이 여러 폴더에 있을 수 있으므로 확인·실패 안내에는 위치와 함께 보인다.
  const entriesOf = (s: Selection): Entry[] =>
    selectedIndices(s).flatMap((i) => {
      const h = hits[i]
      return h ? [{ path: h.path, name: baseName(h.path), type: h.type, label: folderLabel(roots, h.path, homeName) }] : []
    })
  const canDelete = (entries: readonly Entry[]) => canWrite && entries.length > 0 && entries.every((e) => writable(dirName(e.path)))
  const deleteSelection = (s: Selection, permanent: boolean) => {
    const entries = entriesOf(s)
    if (canDelete(entries)) onDelete(entries, permanent)
  }

  const reveal = (i: number) => {
    const el = scrollRef.current
    if (!el) return
    const next = scrollToShow(i, total, el.scrollTop, el.clientHeight)
    if (next !== el.scrollTop) el.scrollTop = next
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const to = moveKey(e.key, sel.focus ?? -1, 1, total, Math.max(1, Math.floor(viewHeight / ROW_HEIGHT) - 1))
    if (to !== null) {
      choose(e.shiftKey ? extendTo(sel, to) : selectOne(to))
      reveal(to)
      e.preventDefault()
      return
    }
    if ((e.key === 'a' || e.key === 'A') && (e.ctrlKey || e.metaKey)) {
      choose(selectAll(sel, total))
      e.preventDefault()
    } else if (e.key === 'Delete') {
      deleteSelection(sel, e.shiftKey)
      e.preventDefault()
    } else if (e.key === 'Enter' && sel.focus !== null && hits[sel.focus]) {
      open(hits[sel.focus])
      e.preventDefault()
    } else if (e.key === 'Escape') {
      if (selectedCount(sel) > 0) choose(NO_SELECTION)
      else onClose()
      e.preventDefault()
    }
  }

  const menuIndex = useRef<number | null>(null)
  const menu = useContextMenuTrigger({
    items: (): ContextMenuItem[] => {
      const i = menuIndex.current
      const h = i === null ? undefined : hits[i]
      if (i === null || !h) return []
      const picked = isSelected(sel, i) ? { ...sel, focus: i } : selectOne(i)
      choose(picked)
      const entries = entriesOf(picked)
      const count = entries.length
      const remove: ContextMenuItem = {
        kind: 'action',
        id: 'delete',
        labelKey: count > 1 ? 'files.menu.deleteMany' : 'files.menu.delete',
        labelParams: { count, total: fmt(count) },
        icon: 'edit-delete-symbolic',
        disabled: !canDelete(entries),
        detailKey: entries.every((e) => writable(dirName(e.path))) ? 'files.menu.deleteKey' : 'files.menu.readOnly',
        onSelect: () => onDelete(entries, false),
      }
      if (count > 1) return [remove]
      const it = itemOf(h)
      const folder = isFolderLike(it)
      const rules = useOpenWithStore.getState().rules
      const out: ContextMenuItem[] = []
      if (folder) out.push({ kind: 'action', id: 'open', labelKey: 'files.menu.open', onSelect: () => onFolder(h.path) })
      else {
        out.push(...openMenuItems(it, rules, (k) => onPreview(h.path, it.name, k), { onChoose: onChooseOpenWith && (() => onChooseOpenWith(it.name)) }))
        out.push({
          kind: 'action',
          id: 'download',
          labelKey: 'files.menu.download',
          icon: 'download-symbolic',
          disabled: h.type !== 'file',
          onSelect: () => onDownload(h.path, it.name),
        })
      }
      out.push({ kind: 'action', id: 'locate', labelKey: 'files.search.locate', icon: 'folder-open-symbolic', onSelect: () => onLocate(h.path) }, remove)
      return out
    },
  })

  // dragged는 끄기 시작한 때의 항목이다. 끄는 동안 결과가 바뀌어도(다른 창의 삭제) 처음 잡은 항목만 옮긴다.
  const dragged = useRef<{ entries: Entry[]; dirs: string[] }>({ entries: [], dirs: [] })
  const { drag, consumeClick } = useRowDrag({
    scrollRef,
    canDrag: canWrite,
    selection: sel,
    itemAt: (i) => {
      const h = hits[i]
      return h && { name: baseName(h.path), path: h.path, folder: isFolderLike(itemOf(h)), movable: true }
    },
    onStart: (s) => {
      const entries = entriesOf(s)
      dragged.current = { entries, dirs: [...byParent(entries).keys()] }
      if (s !== sel) setSel(s)
    },
    dropMode: (target) => props.dropMode(dragged.current.dirs, target),
    onDrop: (_, target) => onMove(dragged.current.entries, target),
    cancelLongPress: menu.cancelLongPress,
  })

  const raf = useRef<number | undefined>(undefined)
  const onScroll = (e: UIEvent<HTMLDivElement>) => {
    const top = e.currentTarget.scrollTop
    if (raf.current !== undefined) return
    raf.current = requestAnimationFrame(() => {
      raf.current = undefined
      setScrollTop(scrollRef.current?.scrollTop ?? top)
    })
  }
  useEffect(
    () => () => {
      if (raf.current !== undefined) cancelAnimationFrame(raf.current)
    },
    [],
  )

  const rows = []
  for (let i = lay.first; i < lay.last; i++) {
    const h = hits[i]
    if (!h) continue
    const it = itemOf(h)
    const kind = kindOf(it)
    const isSel = isSelected(sel, i)
    rows.push(
      <div
        key={h.path}
        id={`${baseId}-s${i}`}
        data-index={i}
        data-drop-path={isFolderLike(it) ? h.path : undefined}
        className={['files-row', 'search', isSel && 'selected', i === sel.focus && 'current'].filter(Boolean).join(' ')}
        role="row"
        aria-rowindex={i + 2}
        aria-selected={isSel}
        style={{ top: lay.top + (i - lay.first) * ROW_HEIGHT }}
        onClick={(e) => {
          if (menu.openedByPress() || consumeClick()) return
          const mod = e.ctrlKey || e.metaKey
          if (e.shiftKey) choose(extendTo(sel, i, mod))
          else if (mod) choose(toggleAt(sel, i))
          else choose(selectOne(i))
          if (e.detail === 2 && !e.shiftKey && !mod) open(h)
        }}
      >
        <span className="files-cell name" role="gridcell">
          <span className="files-icon">
            <IconImage name={kindIcon(kind)} size={20} />
          </span>
          <span className="files-name">{it.name}</span>
        </span>
        <span className="files-cell from" role="gridcell" title={dirName(h.path)}>
          {locationLabel(roots, h.path, homeName)}
        </span>
        <span className="files-cell kind" role="gridcell">
          {h.type === 'unknown' ? '' : t(KIND_KEYS[kind])}
        </span>
      </div>,
    )
  }
  const activeId = sel.focus !== null && sel.focus >= lay.first && sel.focus < lay.last ? `${baseId}-s${sel.focus}` : undefined

  const running = state.status === 'running'
  const status =
    state.status === 'error'
      ? null
      : t(running ? 'files.search.running' : 'files.search.done', { count: total, total: fmt(total), dirs: fmt(state.dirs) })

  return (
    <>
      <div className="files-actions files-search-bar" role="status">
        {running && <span className="files-search-spinner" aria-hidden="true" />}
        <span className="files-search-status">
          {t('files.search.title', { query: search.query, folder: folderLabel(roots, search.path, homeName) })}
          {status && <span>{status}</span>}
        </span>
        {running ? (
          <button type="button" className="addon-button files-action-button" onClick={stop}>
            {t('files.search.stop')}
          </button>
        ) : (
          <button type="button" className="addon-button files-action-button" onClick={onRetry}>
            {t('files.search.again')}
          </button>
        )}
      </div>
      {state.status === 'done' && state.truncated && (
        <p className="addon-banner notice files-banner" role="status">
          <IconImage name="dialog-information-symbolic" size={16} />
          {t('files.search.truncated', { total: fmt(total) })}
        </p>
      )}
      {state.status === 'done' && state.stopped && (
        <p className="addon-banner notice files-banner" role="status">
          <IconImage name="dialog-information-symbolic" size={16} />
          {t('files.search.stopped')}
        </p>
      )}
      {state.status !== 'error' && state.skipped > 0 && (
        <p className="addon-banner notice files-banner" role="status">
          <IconImage name="dialog-warning-symbolic" size={16} />
          {t('files.search.skipped', { count: state.skipped, total: fmt(state.skipped) })}
        </p>
      )}
      {state.status === 'error' && (
        <p className="addon-banner files-banner" role="alert">
          {t(errorKey(state.err))}
        </p>
      )}
      <div className={`files-content${pane ? ' with-pane' : ''}`}>
        <div className="files-list" role="grid" aria-label={t('files.search.label')} aria-rowcount={total + 1} aria-multiselectable="true">
          <div className="files-row header search" role="row" aria-rowindex={1}>
            <span className="files-cell name" role="columnheader">
              {t('files.columns.name')}
            </span>
            <span className="files-cell from" role="columnheader">
              {t('files.search.location')}
            </span>
            <span className="files-cell kind" role="columnheader">
              {t('files.columns.kind')}
            </span>
          </div>
          <div
            ref={scrollRef}
            className="files-scroll"
            tabIndex={0}
            aria-activedescendant={activeId}
            aria-busy={running || undefined}
            onScroll={onScroll}
            onClick={(e) => {
              if (consumeClick() || menu.openedByPress() || rowIndexOf(e.target) !== null) return
              if (selectedCount(sel) > 0) choose(NO_SELECTION)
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
              menuIndex.current = sel.focus
              menu.handlers.onKeyDown(e)
              if (!e.defaultPrevented) onKeyDown(e)
            }}
          >
            <div className="files-spacer" style={{ height: lay.scrollHeight }}>
              {rows}
            </div>
            {!running && total === 0 && state.status !== 'error' && (
              <p className="files-empty">{t('files.list.noMatch', { query: search.query })}</p>
            )}
          </div>
        </div>
        {pane && (
          <InfoPane
            path={pane}
            roots={roots}
            admin={admin}
            followPrivileges={followPrivileges}
            canWrite={canWrite && writable(dirName(pane))}
            onDelete={(it) => onDelete([{ path: pane, name: it.name, type: it.type, label: folderLabel(roots, pane, homeName) }], false)}
            onPreview={(kind) => onPreview(pane, baseName(pane), kind)}
            onClose={() => setPane(null)}
          />
        )}
      </div>
      <footer className="files-status">
        {status && <span>{status}</span>}
        {selectedCount(sel) > 0 && <span>{t('files.status.selected', { count: selectedCount(sel), total: fmt(selectedCount(sel)) })}</span>}
      </footer>
    </>
  )
}
