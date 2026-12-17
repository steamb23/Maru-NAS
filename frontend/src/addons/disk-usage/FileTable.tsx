// 파일 표(큰 파일, 오래된 파일 보기가 함께 쓴다). 조건에 맞는 파일을 쪽 단위로 받고, 여러 개를 골라 지우거나 옮긴다.
import { type KeyboardEvent, useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { type ResultQuery, fetchDiskUsageFiles } from '../../api/diskUsage'
import type { DiskUsageFile, DiskUsageFiles } from '../../api/types.gen'
import { kindIcon, kindOf } from '../../files/kinds'
import { joinPath } from '../../files/paths'
import { useLanguage } from '../../i18n'
import { IconImage } from '../../icons/IconImage'
import { formatBytes, formatCount } from '../common/format'
import { SelectionBar } from './SelectionBar'
import type { OpItem } from './fileOps'
import { placeLabel, shareOf, whenText } from './model'
import { Bar, Check, Failed } from './parts'
import type { ViewProps } from './result'
import { useBlocked } from './useBlocked'
import { useResource } from './useResource'

// PAGE는 한 번에 받는 파일 수다.
const PAGE = 200

interface Props extends Pick<ViewProps, 'record' | 'resultKey' | 'top' | 'topName' | 'admin' | 'ops' | 'fixedBlock' | 'onOpenFiles' | 'idle'> {
  query: ResultQuery
  // bars가 true면 크기 막대를 보인다.
  bars: boolean
  oldest: boolean
  onOldest: (oldest: boolean) => void
  // onLoaded는 조건에 맞는 전체 수와 크기를 알린다.
  onLoaded?: (files: DiskUsageFiles) => void
}

const pathOf = (f: DiskUsageFile) => joinPath(f.dir, f.name)

export function FileTable({ record, resultKey, query, bars, oldest, onOldest, onLoaded, top, topName, admin, ops, fixedBlock, onOpenFiles, idle }: Props) {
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
    () => files.filter((f) => picked.has(pathOf(f))).map((f) => ({ path: pathOf(f), name: f.name, type: 'file', size: f.size, badName: f.badName })),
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
  const onKeyDown = (e: KeyboardEvent<HTMLTableRowElement>, path: string) => {
    if (e.target !== e.currentTarget) return
    const go = (el: Element | null) => el instanceof HTMLElement && el.focus()
    if (e.key === 'ArrowDown') go(e.currentTarget.nextElementSibling)
    else if (e.key === 'ArrowUp') go(e.currentTarget.previousElementSibling)
    else if (e.key === ' ') toggle(path, !picked.has(path))
    else if (e.key === 'Delete' && items.length > 0 && blocked === null) void ops.trash(items)
    else return
    e.preventDefault()
  }

  if (first.error) return <Failed error={first.error} onRetry={first.reload} />
  const largest = files.reduce((m, f) => Math.max(m, f.size), 0)
  const sortable = (old: boolean, label: string) => (
    <button type="button" className={oldest === old ? 'du-sort on' : 'du-sort'} onClick={() => onOldest(old)}>
      {label}
      {oldest === old && <span className={old ? 'du-desc up' : 'du-desc'} aria-hidden="true" />}
    </button>
  )
  return (
    <>
      <div className={first.stale ? 'du-scroll dim' : 'du-scroll'}>
        <table className="du-t du-files" aria-busy={first.stale}>
          <thead>
            <tr>
              <th scope="col" className="du-c-check">
                <Check
                  checked={items.length > 0 && items.length === usable.length}
                  partial={items.length > 0 && items.length < usable.length}
                  disabled={usable.length === 0}
                  label={t('diskUsage.files.pickAll')}
                  onChange={(on) => setPicked(new Set(on ? usable.map(pathOf) : []))}
                />
              </th>
              <th scope="col">{t('diskUsage.table.name')}</th>
              {bars && (
                <th scope="col" className="du-c-plainbar">
                  <span className="du-hidden">{t('diskUsage.table.size')}</span>
                </th>
              )}
              <th scope="col" className="du-r du-c-size" aria-sort={oldest ? undefined : 'descending'}>
                {sortable(false, t('diskUsage.table.size'))}
              </th>
              <th scope="col" className="du-c-date" aria-sort={oldest ? 'ascending' : undefined}>
                {sortable(true, t('diskUsage.table.modified'))}
              </th>
              {admin && (
                <th scope="col" className="du-c-owner">
                  {t('diskUsage.table.owner')}
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {files.map((f, i) => {
              const path = pathOf(f)
              const on = picked.has(path) && !f.badName
              return (
                <tr
                  key={`${path}\n${i}`}
                  className={on ? 'tall sel' : 'tall'}
                  tabIndex={i === 0 ? 0 : -1}
                  onClick={() => !f.badName && only(path)}
                  onKeyDown={(e) => onKeyDown(e, path)}
                >
                  <td className="du-c-check">
                    <Check
                      checked={on}
                      disabled={f.badName}
                      label={t('diskUsage.files.pick', { name: f.name })}
                      onChange={(v) => toggle(path, v)}
                    />
                  </td>
                  <th scope="row">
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
                  </th>
                  {bars && (
                    <td className="du-c-plainbar">
                      <Bar hue={1} width={shareOf(f.size, largest)} />
                    </td>
                  )}
                  <td className="du-r du-num du-c-size">{formatBytes(f.size, lang)}</td>
                  <td className="du-num du-mut du-c-date">{f.mtime ? whenText(f.mtime, lang, undefined, false) : ''}</td>
                  {admin && <td className="du-mut du-ell du-c-owner">{f.owner || t('diskUsage.owner.uid', { uid: f.uid })}</td>}
                </tr>
              )
            })}
          </tbody>
        </table>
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
