// 증가량 보기: 같은 방식으로 스캔한 두 기록을 비교해 차이가 큰 폴더부터 보인다.
import { useTranslation } from 'react-i18next'
import { fetchDiskUsageGrowth } from '../../api/diskUsage'
import type { DiskUsageRecord } from '../../api/types.gen'
import { useLanguage } from '../../i18n'
import { Cell, type Column, DataTable } from '../common/DataTable'
import { formatBytes, formatUnit } from '../common/format'
import { SkeletonRows } from './Skeletons'
import { comparable, deltaClass, deltaText, placeLabel, whenText } from './model'
import { Failed, Select } from './parts'
import type { ViewProps } from './result'
import { useResource } from './useResource'

const DAY_MS = 86_400_000

interface Props extends ViewProps {
  records: readonly DiskUsageRecord[]
  // listing은 기록 목록을 아직 받지 못했는지다. 그동안은 비교할 기록이 없다고 하지 않는다.
  listing: boolean
  onRecord: (id: string) => void
  onBase: (record: DiskUsageRecord) => void
  onManage: () => void
}

export function GrowthView({ record, resultKey, base, records, listing, onRecord, onBase, onManage, onDir, wholeName }: Props) {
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
  const columns: Column[] = [
    { id: 'name', label: t('diskUsage.growth.folder'), flex: true, min: 140 },
    { id: 'chart', label: t('diskUsage.growth.chart'), width: 200, min: 80, hideBelow: 620 },
    { id: 'delta', label: t('diskUsage.table.growth'), align: 'end', width: 100, min: 64 },
    { id: 'before', label: t('diskUsage.growth.before'), align: 'end', width: 96, min: 64, hideBelow: 760 },
    { id: 'after', label: t('diskUsage.growth.after'), align: 'end', width: 100, min: 64 },
  ]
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
      {!base && !listing ? (
        <p className="du-empty">{t(record.state === 'done' ? 'diskUsage.growth.none' : 'diskUsage.growth.partial')}</p>
      ) : growth.error ? (
        <Failed error={growth.error} onRetry={growth.reload} />
      ) : (
        <div className={g && growth.stale ? 'du-scroll dim' : 'du-scroll'} aria-busy={!g}>
          {g && g.items.length === 0 && <p className="du-empty">{t('diskUsage.growth.same')}</p>}
          {(!g || g.items.length > 0) && (
            <DataTable id="disk-usage.growth" columns={columns}>
              <tbody>
                {!g && <SkeletonRows columns={columns} count={8} />}
                {g?.items.map((it) => {
                  const delta = it.after - it.before
                  const label = placeLabel(record.target, wholeName, it.path)
                  return (
                    <tr key={it.path}>
                      <Cell col="name" head>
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
                      </Cell>
                      <Cell col="chart">
                        <div className="du-diverge" aria-hidden="true">
                          <i className={delta > 0 ? 'up' : 'down'} style={{ width: `${largest > 0 ? (Math.abs(delta) / largest) * 50 : 0}%` }} />
                        </div>
                      </Cell>
                      <Cell col="delta">
                        <b>{deltaText(delta, lang)}</b>
                      </Cell>
                      <Cell col="before" className="du-mut">{it.state === 'new' ? '—' : formatBytes(it.before, lang)}</Cell>
                      <Cell col="after">{it.state === 'gone' ? '—' : formatBytes(it.after, lang)}</Cell>
                    </tr>
                  )
                })}
              </tbody>
            </DataTable>
          )}
        </div>
      )}
    </>
  )
}
