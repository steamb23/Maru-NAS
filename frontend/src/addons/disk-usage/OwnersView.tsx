// 소유자 보기(관리자): 소유자별 크기와, 고른 소유자의 파일이 든 폴더.
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { fetchDiskUsageMap, fetchDiskUsageOwners } from '../../api/diskUsage'
import type { DiskUsageOwner } from '../../api/types.gen'
import { useLanguage } from '../../i18n'
import { formatBytes, formatCount } from '../common/format'
import { Treemap } from './Charts'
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
  return (
    <div className="du-split">
      <div className={owners.stale ? 'du-scroll du-pane dim' : 'du-scroll du-pane'} aria-busy={!owners.data}>
        <table className="du-t">
          <thead>
            <tr>
              <th scope="col">{t('diskUsage.table.owner')}</th>
              <th scope="col" className="du-c-bar">
                {t('diskUsage.table.ratio')}
              </th>
              <th scope="col" className="du-r du-c-size">
                {t('diskUsage.table.size')}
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
          <tbody>
            {list.map((o) => (
              <tr key={o.uid} className={o === one ? 'tall sel' : 'tall'} onClick={() => setUid(o.uid)}>
                <th scope="row">
                  <button type="button" className="du-owner" aria-pressed={o === one}>
                    <span className="du-ell">{nameOf(o)}</span>
                    <span className="du-sub">{t(!o.name ? 'diskUsage.owner.unknown' : o.system ? 'diskUsage.owner.system' : 'diskUsage.owner.user')}</span>
                  </button>
                </th>
                <td className="du-c-bar">
                  <Bar hue={1} width={shareOf(o.size, total)} percent={shareOf(o.size, total)} />
                </td>
                <td className="du-r du-num du-c-size">{formatBytes(o.size, lang)}</td>
                {base && <Delta value={o.delta} />}
                <td className="du-r du-num du-mut du-c-files">{formatCount(o.files, lang)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {one && (
        <aside className="du-chart du-owner-side" aria-label={t('diskUsage.owner.files', { name: nameOf(one) })}>
          <div>
            <h3 className="du-ell">{nameOf(one)}</h3>
            <div className="du-sub du-num">{t('diskUsage.owner.byFolder', { size: formatBytes(one.size, lang) })}</div>
          </div>
          {map.error ? (
            <Failed error={map.error} onRetry={map.reload} />
          ) : (
            map.data && !map.stale && <Treemap root={map.data} rootName={nameOf(one)} selected={null} onSelect={(dir) => onShowFiles({ dir, uid: one.uid, ownerName: nameOf(one) })} />
          )}
          <button type="button" className="addon-button" onClick={() => onShowFiles({ dir: record.target, uid: one.uid, ownerName: nameOf(one) })}>
            {t('diskUsage.item.largeFiles')}
          </button>
        </aside>
      )}
    </div>
  )
}
