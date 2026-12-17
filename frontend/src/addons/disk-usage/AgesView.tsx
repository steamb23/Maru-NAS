// 오래된 파일 보기: 마지막으로 수정한 때의 구간별 크기와, 고른 구간보다 오래된 파일.
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { fetchDiskUsageAges } from '../../api/diskUsage'
import { useLanguage } from '../../i18n'
import { formatBytes, formatCount } from '../common/format'
import { FileTable } from './FileTable'
import { Skel } from './Skeletons'
import { AGE_KEYS, AGE_OVER_KEYS, shareOf } from './model'
import { Failed } from './parts'
import type { ViewProps } from './result'
import { useResource } from './useResource'

// DEFAULT_AGE는 처음 고르는 구간이다(2년 넘게 수정하지 않은 파일).
const DEFAULT_AGE = 3
// SKELETON_HEIGHTS는 받는 동안 보일 구간별 막대의 높이다.
const SKELETON_HEIGHTS = ['40%', '65%', '50%', '75%', '45%', '60%']

export function AgesView(p: ViewProps) {
  const { t } = useTranslation()
  const lang = useLanguage()
  const ages = useResource(p.resultKey, (signal) => fetchDiskUsageAges(p.record.id, signal))
  const [from, setFrom] = useState(DEFAULT_AGE)
  const [oldest, setOldest] = useState(false)
  if (ages.error) return <Failed error={ages.error} onRetry={ages.reload} />
  const list = ages.data ?? []
  const over = list.slice(from)
  const files = over.reduce((sum, g) => sum + g.files, 0)
  const largest = list.reduce((m, g) => Math.max(m, g.size), 0)
  return (
    <>
      <div className="du-ages" aria-busy={!ages.data}>
        <div className="du-ages-sum">
          {ages.data ? (
            <>
              <b className="du-num">
                {formatBytes(
                  over.reduce((sum, g) => sum + g.size, 0),
                  lang,
                )}
              </b>
              <span className="du-mut">{t(AGE_OVER_KEYS[from], { count: files, total: formatCount(files, lang) })}</span>
            </>
          ) : (
            <>
              <b>
                <Skel width={96} />
              </b>
              <Skel width={180} />
            </>
          )}
        </div>
        <div className="du-age-bars" role="group" aria-label={t('diskUsage.ages.label')}>
          {!ages.data &&
            AGE_KEYS.map((key, i) => (
              <div key={key} className="du-age du-skel-off" aria-hidden="true">
                <span>
                  <Skel width={48} />
                </span>
                <span className="du-age-track">
                  <Skel className="track" height={SKELETON_HEIGHTS[i]} />
                </span>
                <span className="du-mut">{t(key)}</span>
              </div>
            ))}
          {list.map((g, i) => (
            <button key={AGE_KEYS[i]} type="button" className="du-age" aria-pressed={i >= from} onClick={() => setFrom(i)}>
              <span className="du-num">{formatBytes(g.size, lang)}</span>
              <span className="du-age-track" aria-hidden="true">
                <i style={{ height: `${shareOf(g.size, largest)}%` }} />
              </span>
              <span className="du-mut">{t(AGE_KEYS[i])}</span>
            </button>
          ))}
        </div>
      </div>
      <FileTable {...p} top={p.record.target} topName={p.wholeName} bars={false} oldest={oldest} onOldest={setOldest} query={{ dir: p.record.target, minAge: from || undefined }} />
    </>
  )
}
