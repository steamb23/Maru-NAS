// 스캔 진행 화면.
import { useTranslation } from 'react-i18next'
import type { DiskUsageScan } from '../../api/types.gen'
import { useLanguage } from '../../i18n'
import { formatBytes, formatCount, formatPercent, formatUnit } from '../common/format'
import { scanPercent } from './model'

// elapsedText는 걸린 시간이다: 8초, 2분 8초, 1시간 3분.
function elapsedText(seconds: number, lang: string): string {
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  if (h > 0) return `${formatUnit(h, 'hour', lang)} ${formatUnit(m, 'minute', lang)}`
  if (m > 0) return `${formatUnit(m, 'minute', lang)} ${formatUnit(Math.floor(seconds % 60), 'second', lang)}`
  return formatUnit(Math.floor(seconds), 'second', lang)
}

export function ScanProgress({ scan }: { scan: DiskUsageScan }) {
  const { t } = useTranslation()
  const lang = useLanguage()
  const percent = scanPercent(scan)
  return (
    <span
      className={percent === null ? 'meter du-meter busy' : 'meter du-meter'}
      role="progressbar"
      aria-label={t('diskUsage.scan.progress')}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent ?? undefined}
      aria-valuetext={percent === null ? formatBytes(scan.size, lang) : undefined}
    >
      <span className="meter-fill" style={{ width: `${percent ?? 30}%` }} />
    </span>
  )
}

interface Props {
  scan: DiskUsageScan
  name: string
  // top은 대상의 경로다. 지금 읽는 폴더를 이 아래의 위치로 보인다.
  top: string
  onStop: () => void
  // onPrevious는 스캔하는 동안 이전 결과를 연다. 없으면 이전 결과가 없다.
  onPrevious?: () => void
  // onScan은 다른 사용자가 자기 권한으로 스캔하는 동안 같은 대상을 내가 스캔한다.
  onScan?: () => void
}

export function ScanPage({ scan, name, top, onStop, onPrevious, onScan }: Props) {
  const { t } = useTranslation()
  const lang = useLanguage()
  const percent = scanPercent(scan)
  const current = scan.current?.startsWith(top) ? scan.current.slice(top.length).replace(/^\//, '') : scan.current
  return (
    <div className="du-center du-scan">
      <h3>
        <span className="du-spin big" aria-hidden="true" />
        {t('diskUsage.scan.running', { name })}
      </h3>
      {!scan.mine && <p className="du-sub">{t('diskUsage.scan.by', { user: scan.user })}</p>}
      <div className="du-scan-bar">
        <ScanProgress scan={scan} />
        <div className="du-scan-size du-num">
          <span>
            {formatBytes(scan.size, lang)}
            {scan.used ? ` / ${formatBytes(scan.used, lang)}` : ''}
          </span>
          {percent !== null && <span>{formatPercent(percent, lang, 0)}</span>}
        </div>
        <div className="du-sub du-mono du-ell">{current || ' '}</div>
      </div>
      <dl className="du-scan-kv">
        <div>
          <dt>{t('diskUsage.table.files')}</dt>
          <dd className="du-num">{formatCount(scan.files, lang)}</dd>
        </div>
        <div>
          <dt>{t('diskUsage.scan.dirs')}</dt>
          <dd className="du-num">{formatCount(scan.dirs, lang)}</dd>
        </div>
        <div>
          <dt>{t('diskUsage.scan.elapsed')}</dt>
          <dd className="du-num">{elapsedText(scan.seconds, lang)}</dd>
        </div>
      </dl>
      <div className="du-buttons">
        <button type="button" className="addon-button" onClick={onStop}>
          {t('diskUsage.scan.stop')}
        </button>
        {onPrevious && (
          <button type="button" className="addon-button" onClick={onPrevious}>
            {t('diskUsage.scan.previous')}
          </button>
        )}
        {onScan && (
          <button type="button" className="addon-button" onClick={onScan}>
            {t('diskUsage.scan.start')}
          </button>
        )}
      </div>
      <p className="du-sub">{t('diskUsage.scan.background')}</p>
    </div>
  )
}
