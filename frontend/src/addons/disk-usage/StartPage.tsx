// 시작 화면: 분석할 수 있는 디스크, 공유 폴더, 홈과 연결되지 않은 대상의 기록.
import { useTranslation } from 'react-i18next'
import type { DiskUsageDetached, DiskUsageScan, DiskUsageTarget, DiskUsageTargets } from '../../api/types.gen'
import { useLanguage } from '../../i18n'
import { formatBytes, formatPercent, percentOf } from '../common/format'
import { scanPercent, whenText } from './model'
import { useTargetName } from './useTargetName'

interface Props {
  data: DiskUsageTargets
  scanOf: (target: DiskUsageTarget) => DiskUsageScan | undefined
  onOpen: (target: DiskUsageTarget) => void
  onScan: (target: DiskUsageTarget) => void
  onDeleteDetached: (d: DiskUsageDetached) => void
}

export function StartPage({ data, scanOf, onOpen, onScan, onDeleteDetached }: Props) {
  const { t } = useTranslation()
  const lang = useLanguage()
  const nameOf = useTargetName()
  const disks = data.targets.filter((x) => x.kind === 'disk' || x.kind === 'system')
  const folders = data.targets.filter((x) => x.kind === 'share' || x.kind === 'home')
  const diskName = (path: string | undefined) => {
    const d = data.targets.find((x) => x.path === path)
    return d && nameOf(d)
  }

  const card = (x: DiskUsageTarget, primary: boolean) => {
    const name = nameOf(x)
    const scan = scanOf(x)
    const own = x.latest?.target === x.path
    const disk = diskName(x.disk)
    const about =
      x.kind === 'disk' || x.kind === 'system'
        ? [x.fsType, x.kind === 'system' && t('diskUsage.target.viewOnly'), x.pool && t('diskUsage.target.pool')]
        : [x.kind === 'home' ? x.name : disk, x.readOnly && t('files.nav.readOnly')]
    let state: string
    if (scan) {
      const p = scanPercent(scan)
      state = p === null ? t('diskUsage.item.scanning') : t('diskUsage.target.scanning', { percent: formatPercent(p, lang, 0) })
    } else if (!x.latest) state = t('diskUsage.target.never')
    else if (own) state = t('diskUsage.target.scanned', { when: whenText(x.latest.at, lang) })
    else state = t('diskUsage.target.included', { name: disk ?? x.latest.name })
    const open = Boolean(scan ?? x.latest)
    return (
      <section key={`${x.kind}:${x.path}`} className="du-card" aria-label={name}>
        <div className="du-card-head">
          <div className="du-two">
            <div className="du-card-name du-ell">{name}</div>
            <div className="du-sub du-ell">{about.filter(Boolean).join(' · ') || ' '}</div>
          </div>
          <button
            type="button"
            className={primary ? 'addon-button primary' : 'addon-button'}
            aria-label={t(open ? 'diskUsage.start.openOf' : 'diskUsage.start.scanOf', { name })}
            onClick={() => (open ? onOpen(x) : onScan(x))}
          >
            {t(scan ? 'diskUsage.start.progress' : open ? 'diskUsage.start.open' : 'diskUsage.scan.start')}
          </button>
        </div>
        {x.total ? (
          <span className="meter du-meter" aria-hidden="true">
            <span className="meter-fill" style={{ width: `${percentOf(x.used ?? 0, x.total)}%` }} />
          </span>
        ) : null}
        <div className="du-card-foot du-sub">
          {x.total ? (
            <span className="du-num">
              {formatBytes(x.used ?? 0, lang)} / {formatBytes(x.total, lang)}
            </span>
          ) : null}
          <span>{state}</span>
        </div>
      </section>
    )
  }
  // 처음 열면 무엇을 누를지 하나만 강조한다.
  const main = disks[0] ?? folders[0]
  return (
    <div className="du-start">
      <h3>{t('diskUsage.start.title')}</h3>
      {data.targets.length === 0 && <p className="du-empty">{t('diskUsage.start.none')}</p>}
      {disks.length > 0 && (
        <>
          <h4>{t('diskUsage.nav.disks')}</h4>
          <div className="du-cards">{disks.map((x) => card(x, x === main))}</div>
        </>
      )}
      {folders.length > 0 && (
        <>
          <h4>{t('diskUsage.start.folders')}</h4>
          <div className="du-cards">{folders.map((x) => card(x, x === main))}</div>
        </>
      )}
      {data.detached.length > 0 && (
        <>
          <h4>{t('diskUsage.start.detached')}</h4>
          <p className="du-sub">{t('diskUsage.start.detachedHint')}</p>
          <div className="du-cards">
            {data.detached.map((d) => (
              <section key={`${d.target}:${d.latest.user}`} className="du-card" aria-label={d.name}>
                <div className="du-card-head">
                  <div className="du-two">
                    <div className="du-card-name du-ell" title={d.target}>
                      {d.latest.kind === 'system' ? t('diskUsage.target.system') : d.name}
                    </div>
                    <div className="du-sub du-ell">{t('diskUsage.start.detachedRecords', { count: d.ids.length, size: formatBytes(d.stored, lang) })}</div>
                  </div>
                  <button type="button" className="addon-button" onClick={() => onDeleteDetached(d)}>
                    {t('diskUsage.records.deleteDetached')}
                  </button>
                </div>
              </section>
            ))}
          </div>
        </>
      )}
    </div>
  )
}
