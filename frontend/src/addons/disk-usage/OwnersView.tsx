// 소유자 보기(관리자): 소유자별 크기와, 고른 소유자의 파일이 든 폴더.
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { fetchDiskUsageMap, fetchDiskUsageOwners } from '../../api/diskUsage'
import type { DiskUsageOwner } from '../../api/types.gen'
import { useLanguage } from '../../i18n'
import { Cell, type Column, DataTable } from '../common/DataTable'
import { formatBytes, formatCount } from '../common/format'
import { Treemap } from './Charts'
import { ChartSkeleton, Skel, SkeletonRows } from './Skeletons'
import { shareOf } from './model'
import { Bar, Delta, Failed } from './parts'
import type { ViewProps } from './result'
import { useResource } from './useResource'

export function OwnersView({ record, resultKey, base, onShowFiles }: ViewProps) {
  const { t } = useTranslation()
  const lang = useLanguage()
  const owners = useResource(`${resultKey}|${base?.id ?? ''}`, (signal) => fetchDiskUsageOwners(record.id, { base: base?.id }, signal))
  const [uid, setUid] = useState<number | null>(null)
  const list = owners.data ?? []
  const one = list.find((o) => o.uid === uid) ?? list.at(0)
  const map = useResource(one ? `${resultKey}|${one.uid}` : null, (signal) => fetchDiskUsageMap(record.id, { uid: one?.uid }, signal))
  if (owners.error) return <Failed error={owners.error} onRetry={owners.reload} />
  const total = list.reduce((sum, o) => sum + o.size, 0)
  const nameOf = (o: DiskUsageOwner) => o.name || t('diskUsage.owner.uid', { uid: o.uid })
  const columns: Column[] = [
    { id: 'name', label: t('diskUsage.table.owner'), flex: true, min: 120 },
    { id: 'bar', label: t('diskUsage.table.ratio'), width: 180, min: 80, hideBelow: 420 },
    { id: 'size', label: t('diskUsage.table.size'), align: 'end', width: 96, min: 64 },
    ...(base ? [{ id: 'delta', label: t('diskUsage.table.growth'), align: 'end', width: 96, min: 64 } as const] : []),
    { id: 'files', label: t('diskUsage.table.files'), align: 'end', width: 88, min: 56, hideBelow: 520 },
  ]
  return (
    <div className="du-split">
      <div className={owners.data && owners.stale ? 'du-scroll du-pane dim' : 'du-scroll du-pane'} aria-busy={!owners.data}>
        <DataTable id="disk-usage.owners" columns={columns}>
          <tbody>
            {!owners.data && <SkeletonRows columns={columns} count={4} twoLine />}
            {list.map((o) => (
              <tr key={o.uid} className={o === one ? 'sel' : undefined} onClick={() => setUid(o.uid)}>
                <Cell col="name" head>
                  <button type="button" className="du-owner" aria-pressed={o === one}>
                    <span className="du-ell">{nameOf(o)}</span>
                    <span className="du-sub">{t(!o.name ? 'diskUsage.owner.unknown' : o.system ? 'diskUsage.owner.system' : 'diskUsage.owner.user')}</span>
                  </button>
                </Cell>
                <Cell col="bar">
                  <Bar hue={1} percent={shareOf(o.size, total)} />
                </Cell>
                <Cell col="size">{formatBytes(o.size, lang)}</Cell>
                {base && <Delta value={o.delta} />}
                <Cell col="files" className="du-mut">{formatCount(o.files, lang)}</Cell>
              </tr>
            ))}
          </tbody>
        </DataTable>
      </div>
      {!owners.data && (
        <div className="du-chart du-owner-side" aria-hidden="true">
          <div>
            <h3>
              <Skel width="45%" />
            </h3>
            <div className="du-sub">
              <Skel width="60%" />
            </div>
          </div>
          <ChartSkeleton chart="treemap" />
        </div>
      )}
      {one && (
        <aside className="du-chart du-owner-side" aria-label={t('diskUsage.owner.files', { name: nameOf(one) })} aria-busy={map.stale}>
          <div>
            <h3 className="du-ell">{nameOf(one)}</h3>
            <div className="du-sub du-num">{t('diskUsage.owner.byFolder', { size: formatBytes(one.size, lang) })}</div>
          </div>
          {map.error ? (
            <Failed error={map.error} onRetry={map.reload} />
          ) : map.data && !map.stale ? (
            <Treemap root={map.data} rootName={nameOf(one)} selected={null} onSelect={(dir) => onShowFiles({ dir, uid: one.uid, ownerName: nameOf(one) })} />
          ) : (
            <ChartSkeleton chart="treemap" />
          )}
          <button type="button" className="addon-button" onClick={() => onShowFiles({ dir: record.target, uid: one.uid, ownerName: nameOf(one) })}>
            {t('diskUsage.item.largeFiles')}
          </button>
        </aside>
      )}
    </div>
  )
}
