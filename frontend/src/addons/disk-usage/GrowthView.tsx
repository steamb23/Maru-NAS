// 증가량 보기: 같은 방식으로 스캔한 두 기록을 비교해 차이가 큰 폴더부터 보인다.
import { useTranslation } from 'react-i18next'
import { fetchDiskUsageGrowth } from '../../api/diskUsage'
import type { DiskUsageRecord } from '../../api/types.gen'
import { useLanguage } from '../../i18n'
import { formatBytes, formatUnit } from '../common/format'
import { comparable, deltaClass, deltaText, placeLabel, whenText } from './model'
import { Failed, Select } from './parts'
import type { ViewProps } from './result'
import { useResource } from './useResource'

const DAY_MS = 86_400_000

interface Props extends ViewProps {
  records: readonly DiskUsageRecord[]
  onRecord: (id: string) => void
  onBase: (record: DiskUsageRecord) => void
  onManage: () => void
}

export function GrowthView({ record, resultKey, base, records, onRecord, onBase, onManage, onDir, wholeName }: Props) {
  const { t } = useTranslation()
  const lang = useLanguage()
  const growth = useResource(base ? `${resultKey}|${base.id}` : null, (signal) => fetchDiskUsageGrowth(record.id, base?.id ?? '', signal))
  const others = comparable(records, record)
  const shown = records.filter((r) => !r.hidden && r.state === 'done')
  const g = base ? growth.data : null
  const largest = g?.items.reduce((m, i) => Math.max(m, Math.abs(i.after - i.before)), 0) ?? 0
  const days = base ? Math.round((record.at - base.at) / DAY_MS) : 0
  const option = (r: DiskUsageRecord) => (
    <option key={r.id} value={r.id}>
      {whenText(r.at, lang)}
      {r.mode === 'own' && ` · ${t('diskUsage.mode.ownShort')}`}
    </option>
  )
  return (
    <>
      <div className="du-filters">
        {base && (
          <Select
            label={t('diskUsage.growth.before')}
            value={base.id}
            onChange={(id) => {
              const r = others.find((o) => o.id === id)
              if (r) onBase(r)
            }}
          >
            {others.map(option)}
          </Select>
        )}
        {shown.length > 1 && record.state === 'done' && (
          <Select label={t('diskUsage.growth.after')} value={record.id} onChange={onRecord}>
            {shown.map(option)}
          </Select>
        )}
        <button type="button" className="du-tool" onClick={onManage}>
          {t('diskUsage.records.manage')}
        </button>
        <span className="du-spacer" />
        {g && !growth.stale && (
          <>
            <b className={`du-num ${deltaClass(g.delta)}`}>{deltaText(g.delta, lang)}</b>
            {days > 0 && <span className="du-mut">{t('diskUsage.growth.days', { count: days, time: formatUnit(days, 'day', lang) })}</span>}
          </>
        )}
      </div>
      {!base ? (
        <p className="du-empty">{t(record.state === 'done' ? 'diskUsage.growth.none' : 'diskUsage.growth.partial')}</p>
      ) : growth.error ? (
        <Failed error={growth.error} onRetry={growth.reload} />
      ) : (
        <div className={growth.stale ? 'du-scroll dim' : 'du-scroll'} aria-busy={!g}>
          {g && g.items.length === 0 && <p className="du-empty">{t('diskUsage.growth.same')}</p>}
          {g && g.items.length > 0 && (
            <table className="du-t du-growth">
              <thead>
                <tr>
                  <th scope="col">{t('diskUsage.growth.folder')}</th>
                  <th scope="col" className="du-c-diverge">
                    {t('diskUsage.growth.chart')}
                  </th>
                  <th scope="col" className="du-r du-c-delta">
                    {t('diskUsage.table.growth')}
                  </th>
                  <th scope="col" className="du-r du-c-size du-c-before">
                    {t('diskUsage.growth.before')}
                  </th>
                  <th scope="col" className="du-r du-c-size">
                    {t('diskUsage.growth.after')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {g.items.map((it) => {
                  const delta = it.after - it.before
                  const label = placeLabel(record.target, wholeName, it.path)
                  return (
                    <tr key={it.path} className="tall">
                      <th scope="row">
                        <div className="du-cell">
                          {it.state === 'gone' ? (
                            <span className="du-ell" title={it.path}>
                              {label}
                            </span>
                          ) : (
                            <button type="button" className="du-link du-ell" title={it.path} onClick={() => onDir(it.path)}>
                              {label}
                            </button>
                          )}
                          {it.state && <span className={it.state === 'new' ? 'badge du-accent' : 'badge'}>{t(it.state === 'new' ? 'diskUsage.growth.new' : 'diskUsage.growth.gone')}</span>}
                        </div>
                      </th>
                      <td className="du-c-diverge">
                        <div className="du-diverge" aria-hidden="true">
                          <i className={delta > 0 ? 'up' : 'down'} style={{ width: `${largest > 0 ? (Math.abs(delta) / largest) * 50 : 0}%` }} />
                        </div>
                      </td>
                      <td className="du-r du-num du-c-delta">
                        <b>{deltaText(delta, lang)}</b>
                      </td>
                      <td className="du-r du-num du-mut du-c-size du-c-before">{it.state === 'new' ? '—' : formatBytes(it.before, lang)}</td>
                      <td className="du-r du-num du-c-size">{it.state === 'gone' ? '—' : formatBytes(it.after, lang)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </div>
      )}
    </>
  )
}
