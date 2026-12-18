// 파일 표(큰 파일, 오래된 파일 보기가 함께 쓴다). 조건에 맞는 파일을 쪽 단위로 받고, 여러 개를 골라 지우거나 옮긴다.
// 파일을 두 번 누르면 미리보기 창에 열고, 오른쪽 클릭 메뉴로 다른 형식으로 열 수 있다.
import { type KeyboardEvent, useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { type ResultQuery, fetchDiskUsageFiles } from '../../api/diskUsage'
import type { DiskUsageFile, DiskUsageFiles } from '../../api/types.gen'
import { kindIcon, kindOf } from '../../files/kinds'
import { joinPath } from '../../files/paths'
import { useLanguage } from '../../i18n'
import { IconImage } from '../../icons/IconImage'
import type { ContextMenuItem } from '../../shell/contextMenu'
import { useContextMenuTrigger } from '../../shell/useContextMenuTrigger'
import { Cell, type Column, DataTable } from '../common/DataTable'
import { SizeMeter } from '../common/SizeMeter'
import { formatBytes, formatCount } from '../common/format'
import { SelectionBar } from './SelectionBar'
import { SkeletonRows } from './Skeletons'
import type { OpItem } from './fileOps'
import { copyPathItems, openFilesItem } from './itemMenu'
import { placeLabel, shareOf, whenText } from './model'
import { Check, Failed } from './parts'
import type { ViewProps } from './result'
import { useBlocked } from './useBlocked'
import { useResource } from './useResource'

// PAGE는 한 번에 받는 파일 수다.
const PAGE = 200

interface Props extends Pick<ViewProps, 'record' | 'resultKey' | 'top' | 'topName' | 'admin' | 'ops' | 'fixedBlock' | 'onOpenFiles' | 'onPreview' | 'openItems' | 'idle'> {
  query: ResultQuery
  // bars가 true면 크기 막대를 보인다.
  bars: boolean
  oldest: boolean
  onOldest: (oldest: boolean) => void
  // onLoaded는 조건에 맞는 전체 수와 크기를 알린다.
  onLoaded?: (files: DiskUsageFiles) => void
}

const pathOf = (f: DiskUsageFile) => joinPath(f.dir, f.name)
const opOf = (f: DiskUsageFile): OpItem => ({ path: pathOf(f), name: f.name, type: 'file', size: f.size, badName: f.badName })

export function FileTable({ record, resultKey, query, bars, oldest, onOldest, onLoaded, top, topName, admin, ops, fixedBlock, onOpenFiles, onPreview, openItems, idle }: Props) {
  const { t } = useTranslation()
  const lang = useLanguage()
  const key = `${resultKey}|${JSON.stringify(query)}|${oldest}`
  const first = useResource(key, (signal) => fetchDiskUsageFiles(record.id, { ...query, sort: oldest ? 'oldest' : undefined, limit: PAGE }, signal))
  // more는 첫 쪽 뒤에 이어 받은 파일이다. 조건이 바뀌면(key) 버린다.
  const [more, setMore] = useState<{ key: string; items: readonly DiskUsageFile[] }>({ key: '', items: [] })
  const [loading, setLoading] = useState(false)
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
  const { data } = first
  useEffect(() => {
    if (data && !first.stale) onLoaded?.(data)
  }, [data, first.stale, onLoaded])

  const files = useMemo(() => (data ? [...data.items, ...(more.key === key ? more.items : [])] : []), [data, more, key])
  // 목록에서 사라진 파일(지운 것, 조건이 바뀐 것)은 고른 것에서 빠진다.
  const items = useMemo<OpItem[]>(
    () => files.filter((f) => picked.has(pathOf(f))).map(opOf),
    [files, picked],
  )
  const blocked = useBlocked(items, fixedBlock)

  const loadMore = async () => {
    setLoading(true)
    try {
      const next = await fetchDiskUsageFiles(record.id, { ...query, sort: oldest ? 'oldest' : undefined, offset: files.length, limit: PAGE })
      setMore((m) => ({ key, items: [...(m.key === key ? m.items : []), ...next.items] }))
    } catch {
      // 단추가 남아 있으므로 다시 누르면 된다.
    } finally {
      setLoading(false)
    }
  }
  const toggle = useCallback((path: string, on: boolean) => {
    setPicked((s) => {
      const next = new Set(s)
      if (on) next.add(path)
      else next.delete(path)
      return next
    })
  }, [])
  const only = (path: string) => setPicked((s) => (s.size === 1 && s.has(path) ? new Set() : new Set([path])))
  const usable = files.filter((f) => !f.badName)
  const onKeyDown = (e: KeyboardEvent<HTMLTableRowElement>, f: DiskUsageFile) => {
    if (e.target !== e.currentTarget) return
    const path = pathOf(f)
    const go = (el: Element | null) => el instanceof HTMLElement && el.focus()
    if (e.key === 'ArrowDown') go(e.currentTarget.nextElementSibling)
    else if (e.key === 'ArrowUp') go(e.currentTarget.previousElementSibling)
    else if (e.key === ' ') toggle(path, !picked.has(path))
    else if (e.key === 'Enter') onPreview(opOf(f))
    else if (e.key === 'Delete' && items.length > 0 && blocked === null) void ops.trash(items)
    else return
    e.preventDefault()
  }

  // 메뉴는 누른 줄의 파일 하나를 다룬다. 고른 것(체크)은 바꾸지 않으며, 고른 것의 작업은 아래 막대에서 한다.
  const menu = useContextMenuTrigger({
    items: (el): ContextMenuItem[] => {
      const f = files[Number(el.dataset.index)]
      if (!f || f.badName) return []
      const it = opOf(f)
      return [...openItems(it, fixedBlock), openFilesItem(it, fixedBlock, onOpenFiles), ...copyPathItems(it.path)]
    },
  })

  if (first.error) return <Failed error={first.error} onRetry={first.reload} />
  const largest = files.reduce((m, f) => Math.max(m, f.size), 0)
  const columns: Column<'size' | 'modified'>[] = [
    {
      id: 'check',
      label: t('diskUsage.files.pickAll'),
      header: (
        <Check
          checked={items.length > 0 && items.length === usable.length}
          partial={items.length > 0 && items.length < usable.length}
          disabled={usable.length === 0}
          label={t('diskUsage.files.pickAll')}
          onChange={(on) => setPicked(new Set(on ? usable.map(pathOf) : []))}
        />
      ),
      width: 40,
      fixed: true,
    },
    { id: 'name', label: t('diskUsage.table.name'), flex: true, min: 200 },
    bars
      ? { id: 'size', label: t('diskUsage.table.size'), sortKey: 'size', width: 220, min: 90 }
      : { id: 'size', label: t('diskUsage.table.size'), sortKey: 'size', align: 'end', width: 96, min: 64 },
    { id: 'modified', label: t('diskUsage.table.modified'), sortKey: 'modified', width: 124, min: 80, hideBelow: 620 },
    ...(admin ? [{ id: 'owner', label: t('diskUsage.table.owner'), width: 112, min: 64, hideBelow: 760 } as const] : []),
  ]
  return (
    <>
      <div className={data && first.stale ? 'du-scroll dim' : 'du-scroll'}>
        <DataTable id={bars ? 'disk-usage.files' : 'disk-usage.old-files'} columns={columns} aria-busy={first.stale}
          sort={{ key: oldest ? 'modified' : 'size', dir: oldest ? 'asc' : 'desc' }} onSort={(k) => onOldest(k === 'modified')}>
          <tbody>
            {!data && <SkeletonRows columns={columns} count={8} icon twoLine />}
            {files.map((f, i) => {
              const path = pathOf(f)
              const on = picked.has(path) && !f.badName
              return (
                <tr
                  key={`${path}\n${i}`}
                  className={on ? 'sel' : undefined}
                  data-index={i}
                  tabIndex={i === 0 ? 0 : -1}
                  {...menu.handlers}
                  // only는 고른 줄을 다시 누르면 고르기를 푼다. 두 번 누르기는 첫 누름이 풀었을 수 있으므로 그 줄만 다시 고른다.
                  onClick={(e) => e.detail < 2 && !f.badName && only(path)}
                  onDoubleClick={() => {
                    if (f.badName) return
                    setPicked(new Set([path]))
                    onPreview(opOf(f))
                  }}
                  onKeyDown={(e) => {
                    menu.handlers.onKeyDown(e)
                    if (!e.defaultPrevented) onKeyDown(e, f)
                  }}
                >
                  <Cell col="check">
                    <Check
                      checked={on}
                      disabled={f.badName}
                      label={t('diskUsage.files.pick', { name: f.name })}
                      onChange={(v) => toggle(path, v)}
                    />
                  </Cell>
                  <Cell col="name" head>
                    <div className="du-cell">
                      <IconImage name={kindIcon(kindOf({ name: f.name, type: 'file' }))} size={16} />
                      <div className="du-two">
                        <div className="du-ell" title={f.name}>
                          {f.name}
                        </div>
                        <div className="du-sub du-ell" title={f.dir}>
                          {placeLabel(top, topName, f.dir)}
                        </div>
                      </div>
                    </div>
                  </Cell>
                  <Cell col="size">
                    {bars ? <SizeMeter text={formatBytes(f.size, lang)} percent={shareOf(f.size, largest)} /> : formatBytes(f.size, lang)}
                  </Cell>
                  <Cell col="modified" className="du-mut">{f.mtime ? whenText(f.mtime, lang, undefined, false) : ''}</Cell>
                  {admin && <Cell col="owner" className="du-mut du-ell">{f.owner || t('diskUsage.owner.uid', { uid: f.uid })}</Cell>}
                </tr>
              )
            })}
          </tbody>
        </DataTable>
        {data && files.length === 0 && <p className="du-empty">{t('diskUsage.files.empty')}</p>}
        {data && files.length < data.total && !first.stale && (
          <div className="du-more">
            <button type="button" className="du-link" disabled={loading} onClick={() => void loadMore()}>
              {t('diskUsage.table.more', { total: formatCount(data.total - files.length, lang) })}
            </button>
          </div>
        )}
        {data && data.minSize > 0 && <p className="du-note">{t('diskUsage.files.minSize', { size: formatBytes(data.minSize, lang, 0) })}</p>}
      </div>
      <SelectionBar
        items={items}
        blocked={blocked}
        ops={ops}
        idle={idle}
        onOpen={items.length === 1 ? () => onOpenFiles(items[0]) : undefined}
        label={
          <>
            <b className="du-ell">
              {items.length === 1 ? items[0].name : t('diskUsage.files.picked', { count: items.length, total: formatCount(items.length, lang) })}
            </b>
            <span className="du-num du-mut">
              {formatBytes(
                items.reduce((sum, i) => sum + i.size, 0),
                lang,
              )}
            </span>
          </>
        }
      />
    </>
  )
}
