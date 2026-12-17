// 폴더 보기: 폴더 트리 표와 시각화(트리맵, 원형). 표와 그래프는 고른 항목과 색을 함께 쓴다. 폴더를 두 번 누르면 그
// 폴더로 들어간다.
import type { ParseKeys } from 'i18next'
import { type KeyboardEvent, type MouseEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { fetchDiskUsageChildren, fetchDiskUsageMap } from '../../api/diskUsage'
import type { DiskUsageItem } from '../../api/types.gen'
import { kindIcon, kindOf } from '../../files/kinds'
import { joinPath, within } from '../../files/paths'
import { useLanguage } from '../../i18n'
import { IconImage } from '../../icons/IconImage'
import type { ContextMenuItem } from '../../shell/contextMenu'
import { useContextMenuTrigger } from '../../shell/useContextMenuTrigger'
import { formatBytes, formatCount } from '../common/format'
import { Ring, Treemap } from './Charts'
import { SelectionBar } from './SelectionBar'
import { useChartStore } from './chartStore'
import { type OpItem, itemOf } from './fileOps'
import { type Hue, ancestorsIn, crumbsIn, folderHues, shareOf } from './model'
import { Bar, Delta, Failed, Spinner } from './parts'
import type { ViewProps } from './result'
import { canOpen, useBlocked } from './useBlocked'
import { useResource } from './useResource'

// PAGE는 폴더 하나에서 한 번에 받는 항목 수다(서버 상한 500).
const PAGE = 200
const MAX_LIMIT = 500

interface Folder {
  // key는 어느 결과에서 받은 것인지다(resultKey). 결과가 바뀌면 다시 받는다.
  key: string
  items: readonly DiskUsageItem[]
  total: number
  size: number
  error?: unknown
}

interface Row {
  id: string
  item: DiskUsageItem
  // path는 이름 없는 묶음이면 없다.
  path: string | null
  parent: string
  parentSize: number
  depth: number
  hue: Hue
}

export function FoldersView({ record, resultKey, base, top, topName, dir, onDir, ops, fixedBlock, rescan, canRescan, rescanning, onShowFiles, onOpenFiles, idle }: ViewProps) {
  const { t } = useTranslation()
  const lang = useLanguage()
  const chart = useChartStore((s) => s.chart)
  const [folders, setFolders] = useState<Readonly<Record<string, Folder>>>({})
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const [selected, setSelected] = useState<string | null>(null)
  const asked = useRef(new Set<string>())
  const tableRef = useRef<HTMLTableSectionElement>(null)
  const key = `${resultKey}|${base?.id ?? ''}`
  const mapKey = chart && chart !== 'off' ? `${resultKey}|${dir}` : null
  const map = useResource(mapKey, (signal) => fetchDiskUsageMap(record.id, { dir }, signal))

  const load = useCallback(
    (path: string, offset: number, limit: number) => {
      const ask = `${key}|${path}|${offset}`
      if (asked.current.has(ask)) return
      asked.current.add(ask)
      fetchDiskUsageChildren(record.id, { dir: path, base: base?.id, offset, limit }).then(
        (c) =>
          setFolders((s) => {
            const prev = s[path]
            const items = offset > 0 && prev?.key === key ? [...prev.items, ...c.items] : c.items
            return { ...s, [path]: { key, items, total: c.total, size: c.size } }
          }),
        (error: unknown) => {
          asked.current.delete(ask)
          setFolders((s) => ({ ...s, [path]: { key, items: [], total: 0, size: 0, error } }))
        },
      )
    },
    [key, record.id, base?.id],
  )

  // 보이는 폴더 가운데 지금 결과로 받지 않은 것을 받는다. 결과를 고쳐 다시 받을 때는 보던 만큼 한 번에 받는다.
  useEffect(() => {
    const want = [dir, ...open].filter((p) => p === dir || (within(p, dir) && ancestorsIn(dir, p).every((a) => a === dir || open.has(a))))
    for (const p of want) {
      const f = folders[p]
      if (f?.key !== key) load(p, 0, Math.min(MAX_LIMIT, Math.max(PAGE, f?.items.length ?? 0)))
    }
  }, [dir, open, folders, key, load])

  const { rows, more } = useMemo(() => {
    const rows: Row[] = []
    // more는 받지 않은 항목이 남은 폴더다(그 폴더의 마지막 줄 뒤에 단추를 둔다).
    const more = new Map<string, { dir: string; left: number; depth: number }>()
    const hues = folderHues(dir, folders[dir]?.items ?? [])
    const walk = (path: string, depth: number, hue: Hue | null) => {
      const f = folders[path]
      if (!f) return
      for (const item of f.items) {
        const p = item.type === 'small' || item.badName ? null : joinPath(path, item.name)
        const h = hue ?? (p ? (hues.get(p) ?? 0) : 0)
        rows.push({ id: p ?? `${path}\n${item.type}:${item.name}`, item, path: p, parent: path, parentSize: f.size, depth, hue: h })
        if (p && item.type === 'dir' && open.has(p)) walk(p, depth + 1, h)
      }
      if (rows.length > 0 && f.items.length < f.total) more.set(rows[rows.length - 1].id, { dir: path, left: f.total - f.items.length, depth })
    }
    walk(dir, 0, null)
    return { rows, more }
  }, [dir, folders, open])

  const row = rows.find((r) => r.id === selected) ?? null
  const items = useMemo<OpItem[]>(() => {
    const it = row && itemOf(row.parent, row.item)
    return it ? [it] : []
  }, [row])
  const blocked = useBlocked(items, fixedBlock)

  const toggle = (path: string, to?: boolean) =>
    setOpen((s) => {
      const next = new Set(s)
      if (to ?? !s.has(path)) next.add(path)
      else next.delete(path)
      return next
    })
  const enter = (path: string) => {
    setSelected(null)
    onDir(path)
  }
  // 그래프에서 고르면 트리를 그 항목이 보이게 펼친다.
  const reveal = (path: string) => {
    setOpen((s) => new Set([...s, ...ancestorsIn(dir, path)]))
    setSelected(path)
  }
  // 고른 줄이 화면 밖이면 보이게 한다(그래프에서 골랐거나 펼친 폴더를 막 받았을 때).
  const shown = row !== null
  useEffect(() => {
    if (shown) tableRef.current?.querySelector('tr.sel')?.scrollIntoView({ block: 'nearest' })
  }, [selected, shown])

  const focusRow = (i: number) => {
    const r = rows[i]
    if (!r) return
    setSelected(r.id)
    tableRef.current?.querySelector<HTMLElement>(`tr[data-index="${i}"]`)?.focus()
  }
  const onKeyDown = (e: KeyboardEvent, r: Row, i: number) => {
    if (e.target !== e.currentTarget) return
    const isDir = r.path !== null && r.item.type === 'dir' && r.item.more === true
    if (e.key === 'ArrowDown') focusRow(i + 1)
    else if (e.key === 'ArrowUp') focusRow(i - 1)
    else if (e.key === 'ArrowRight' && isDir && r.path) toggle(r.path, true)
    else if (e.key === 'ArrowLeft') {
      if (isDir && r.path && open.has(r.path)) toggle(r.path, false)
      else focusRow(rows.findIndex((x) => x.path === r.parent))
    } else if (e.key === 'Enter' && isDir && r.path) enter(r.path)
    else if (e.key === 'Backspace' && dir !== top) enter(crumbs[crumbs.length - 2].path)
    else if (e.key === 'Delete' && items.length > 0 && blocked === null) void ops.trash(items)
    else if (e.key === ' ') setSelected(r.id)
    else return
    e.preventDefault()
  }

  const menu = useContextMenuTrigger({
    items: (el) => {
      const r = rows[Number(el.dataset.index)]
      if (!r) return []
      setSelected(r.id)
      return menuItems(r)
    },
  })
  const menuItems = (r: Row): ContextMenuItem[] => {
    const path = r.path
    const it = itemOf(r.parent, r.item)
    if (!path || !it) return []
    // 메뉴를 열 때는 이 줄의 확인이 끝나지 않았을 수 있다. 그때는 막지 않고 서버의 답을 보인다.
    const reason = r.id === selected ? blocked : fixedBlock
    const op = (id: string, labelKey: ParseKeys, icon: 'go-next-symbolic' | 'user-trash-symbolic' | 'edit-delete-symbolic', run: () => void): ContextMenuItem => ({
      kind: 'action',
      id,
      labelKey,
      icon,
      disabled: Boolean(reason),
      detailKey: reason ? 'diskUsage.blocked.short' : undefined,
      onSelect: run,
    })
    const out: ContextMenuItem[] = []
    if (r.item.type === 'dir') {
      out.push(
        { kind: 'action', id: 'enter', labelKey: 'diskUsage.item.enter', icon: 'go-down-symbolic', onSelect: () => enter(path) },
        { kind: 'action', id: 'files', labelKey: 'diskUsage.item.largeFiles', icon: 'edit-find-symbolic', onSelect: () => onShowFiles({ dir: path }) },
      )
    }
    out.push({ kind: 'action', id: 'open', labelKey: 'diskUsage.item.openFiles', icon: 'folder-open-symbolic', disabled: !canOpen(reason), onSelect: () => onOpenFiles(it) })
    if (r.item.type === 'dir') {
      out.push({
        kind: 'action',
        id: 'rescan',
        labelKey: 'diskUsage.item.rescan',
        icon: 'view-refresh-symbolic',
        disabled: !canRescan,
        detailKey: canRescan ? undefined : rescanning ? 'diskUsage.item.scanning' : 'diskUsage.item.latestOnly',
        onSelect: () => rescan(path),
      })
    }
    out.push(
      { kind: 'separator', id: 's1' },
      op('move', 'diskUsage.move.open', 'go-next-symbolic', () => void ops.move([it])),
      op('trash', 'files.delete.trashButton', 'user-trash-symbolic', () => void ops.trash([it])),
      op('delete', 'files.delete.permanentButton', 'edit-delete-symbolic', () => void ops.remove([it])),
    )
    if (navigator.clipboard) {
      out.push(
        { kind: 'separator', id: 's2' },
        { kind: 'action', id: 'copy', labelKey: 'diskUsage.item.copyPath', icon: 'edit-copy-symbolic', onSelect: () => void navigator.clipboard.writeText(path).catch(() => {}) },
      )
    }
    return out
  }

  const crumbs = crumbsIn(top, topName, dir)
  const path = (
    <nav className="du-path" aria-label={t('diskUsage.path')}>
      {crumbs.map((c, i) => (
        <button key={c.path} type="button" aria-current={i === crumbs.length - 1 ? 'page' : undefined} onClick={() => enter(c.path)}>
          {c.name}
        </button>
      ))}
    </nav>
  )
  const current = folders[dir]
  const hasChart = chart !== null && chart !== 'off'

  if (current?.error && current.key === key) {
    return (
      <>
        {dir !== top && <div className="du-path-row show">{path}</div>}
        <Failed
          error={current.error}
          onRetry={() =>
            setFolders((s) => {
              const { [dir]: _, ...rest } = s
              return rest
            })
          }
        />
      </>
    )
  }

  return (
    <>
      <div className="du-split">
        <div className="du-col">
          {dir !== top && <div className={hasChart ? 'du-path-row' : 'du-path-row show'}>{path}</div>}
          <div className={current && current.key !== key ? 'du-scroll dim' : 'du-scroll'}>
            <table className="du-t du-tree" role="treegrid" aria-label={t('diskUsage.tabs.folders')} aria-busy={!current}>
              <thead>
                <tr>
                  <th scope="col">{t('diskUsage.table.name')}</th>
                  <th scope="col" className="du-r du-c-size" aria-sort="descending">
                    {t('diskUsage.table.size')} <span className="du-desc" aria-hidden="true" />
                  </th>
                  <th scope="col" className="du-c-bar">
                    {t('diskUsage.table.share')}
                  </th>
                  {base && (
                    <th scope="col" className="du-r du-c-delta">
                      {t('diskUsage.table.growth')}
                    </th>
                  )}
                  <th scope="col" className="du-r du-c-files">
                    {t('diskUsage.table.files')}
                  </th>
                </tr>
              </thead>
              <tbody ref={tableRef}>
                {rows.map((r, i) => {
                  const it = r.item
                  const isDir = it.type === 'dir'
                  const isOpen = r.path !== null && open.has(r.path)
                  const left = more.get(r.id)
                  const busy = isDir && r.path !== null && rescanning === r.path
                  return [
                    <tr
                      key={r.id}
                      data-index={i}
                      {...menu.handlers}
                      onKeyDown={(e) => {
                        menu.handlers.onKeyDown(e)
                        if (!e.defaultPrevented) onKeyDown(e, r, i)
                      }}
                      className={r.id === selected ? 'sel' : undefined}
                      tabIndex={r.id === selected || (!row && i === 0) ? 0 : -1}
                      aria-level={r.depth + 1}
                      aria-selected={r.id === selected}
                      aria-expanded={isDir && it.more ? isOpen : undefined}
                      onClick={() => setSelected(r.id)}
                      onDoubleClick={() => isDir && it.more && r.path && enter(r.path)}
                    >
                      <th scope="row">
                        <div className="du-cell" style={{ paddingLeft: r.depth * 18 }}>
                          {isDir && it.more && r.path ? (
                            <button
                              type="button"
                              tabIndex={-1}
                              className="du-tw"
                              aria-label={t(isOpen ? 'diskUsage.table.collapse' : 'diskUsage.table.expand')}
                              onClick={(e: MouseEvent) => {
                                e.stopPropagation()
                                if (r.path) toggle(r.path)
                              }}
                              onDoubleClick={(e) => e.stopPropagation()}
                            >
                              <span className={isOpen ? 'du-tri open' : 'du-tri'} aria-hidden="true" />
                            </button>
                          ) : (
                            <span className="du-tw" aria-hidden="true" />
                          )}
                          <IconImage name={isDir ? 'folder-open-symbolic' : it.type === 'small' ? 'view-list-symbolic' : kindIcon(kindOf({ name: it.name, type: 'file' }))} size={16} />
                          <span className={it.type === 'small' ? 'du-ell du-mut' : 'du-ell'} title={it.type === 'small' ? undefined : it.name}>
                            {it.type === 'small' ? t('diskUsage.item.smallCount', { count: it.files, total: formatCount(it.files, lang) }) : it.name}
                          </span>
                          {it.unreadable && <span className="badge">{t('diskUsage.item.unreadable')}</span>}
                          {it.skipped && <span className="badge">{t('diskUsage.item.skipped')}</span>}
                          {busy && <Spinner label={t('diskUsage.item.scanning')} />}
                        </div>
                      </th>
                      <td className="du-r du-num du-c-size">{it.skipped ? '' : formatBytes(it.size, lang)}</td>
                      <td className="du-c-bar">
                        <Bar hue={r.hue} width={shareOf(it.size, r.parentSize)} percent={shareOf(it.size, r.parentSize)} />
                      </td>
                      {base && <Delta value={it.delta} />}
                      <td className="du-r du-num du-mut du-c-files">{isDir || it.type === 'small' ? formatCount(it.files, lang) : ''}</td>
                    </tr>,
                    left && (
                      <tr key={`${left.dir}\nmore`}>
                        <td colSpan={base ? 5 : 4}>
                          <div className="du-cell" style={{ paddingLeft: left.depth * 18 + 22 }}>
                            <button type="button" className="du-link" onClick={() => load(left.dir, folders[left.dir].items.length, PAGE)}>
                              {t('diskUsage.table.more', { total: formatCount(left.left, lang) })}
                            </button>
                          </div>
                        </td>
                      </tr>
                    ),
                  ]
                })}
              </tbody>
            </table>
            {current && current.items.length === 0 && <p className="du-empty">{t('diskUsage.table.empty')}</p>}
          </div>
        </div>
        {hasChart && (
          <aside className="du-chart" aria-label={t('diskUsage.chart.label')}>
            {path}
            {map.error ? (
              <Failed error={map.error} onRetry={map.reload} />
            ) : (
              map.data &&
              (chart === 'ring' ? (
                <Ring root={map.data} rootName={crumbs[crumbs.length - 1].name} selected={row?.path ?? null} onSelect={reveal} onEnter={enter} />
              ) : (
                <Treemap root={map.data} rootName={crumbs[crumbs.length - 1].name} selected={row?.path ?? null} onSelect={reveal} onEnter={enter} />
              ))
            )}
          </aside>
        )}
      </div>
      <SelectionBar
        items={items}
        blocked={blocked}
        ops={ops}
        idle={idle}
        onOpen={items.length === 1 ? () => onOpenFiles(items[0]) : undefined}
        label={
          row && (
            <>
              <b className="du-ell">{row.item.name}</b>
              <span className="du-num du-mut">
                {formatBytes(row.item.size, lang)}
                {row.item.type === 'dir' && ` · ${t('diskUsage.item.files', { count: row.item.files, total: formatCount(row.item.files, lang) })}`}
              </span>
            </>
          )
        }
      />
    </>
  )
}
