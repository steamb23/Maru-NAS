// 파일 종류 보기: 종류별 비율 띠와 표. 종류를 펼치면 확장자별 크기를 보인다.
import { Fragment, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { fetchDiskUsageKinds } from '../../api/diskUsage'
import { useLanguage } from '../../i18n'
import { IconImage } from '../../icons/IconImage'
import { formatBytes, formatCount } from '../common/format'
import { KIND_HUES, KIND_KEYS, percentText, shareOf } from './model'
import { Bar, Delta, Failed } from './parts'
import type { ViewProps } from './result'
import { useResource } from './useResource'

export function KindsView({ record, resultKey, base, onShowFiles }: ViewProps) {
  const { t } = useTranslation()
  const lang = useLanguage()
  const kinds = useResource(`${resultKey}|${base?.id ?? ''}`, (signal) => fetchDiskUsageKinds(record.id, { base: base?.id }, signal))
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  if (kinds.error) return <Failed error={kinds.error} onRetry={kinds.reload} />
  if (!kinds.data) return <div className="du-scroll" aria-busy="true" />
  const list = kinds.data
  const total = list.reduce((sum, k) => sum + k.size, 0)
  const colored = list.filter((k) => KIND_HUES[k.kind] !== 0 && k.size > 0)
  const rest = total - colored.reduce((sum, k) => sum + k.size, 0)
  const parts = [...colored.map((k) => ({ key: k.kind as string, hue: KIND_HUES[k.kind], name: t(KIND_KEYS[k.kind]), size: k.size })), { key: 'rest', hue: 0 as const, name: t('diskUsage.kinds.rest'), size: rest }].filter(
    (p) => p.size > 0,
  )
  const toggle = (kind: string) =>
    setOpen((s) => {
      const next = new Set(s)
      if (!next.delete(kind)) next.add(kind)
      return next
    })
  if (total === 0) return <p className="du-empty">{t('diskUsage.table.empty')}</p>
  return (
    <div className={kinds.stale ? 'du-scroll du-pane dim' : 'du-scroll du-pane'}>
      <div className="du-stack" role="img" aria-label={t('diskUsage.kinds.label')}>
        {parts.map((p) => (
          <i key={p.key} className={`du-k${p.hue}`} style={{ flexGrow: p.size / total }} title={`${p.name} · ${formatBytes(p.size, lang)}`} />
        ))}
      </div>
      <div className="du-legend">
        {parts.map((p) => (
          <span key={p.key} className={`du-k${p.hue}`}>
            <i className="du-sw" aria-hidden="true" />
            {p.name} {percentText(shareOf(p.size, total), lang)}
          </span>
        ))}
      </div>
      <table className="du-t">
        <thead>
          <tr>
            <th scope="col">{t('diskUsage.files.kind')}</th>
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
            <th scope="col" className="du-c-action">
              <span className="du-hidden">{t('diskUsage.item.largeFiles')}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {list.map((k) => {
            const hue = KIND_HUES[k.kind]
            const isOpen = open.has(k.kind)
            const name = t(KIND_KEYS[k.kind])
            return (
              <Fragment key={k.kind}>
                <tr className="tall" onClick={() => k.exts.length > 0 && toggle(k.kind)}>
                  <th scope="row">
                    <div className={`du-cell du-k${hue}`}>
                      <button
                        type="button"
                        className="du-tw"
                        aria-expanded={isOpen}
                        aria-label={t(isOpen ? 'diskUsage.kinds.collapse' : 'diskUsage.kinds.expand', { name })}
                        style={k.exts.length === 0 ? { visibility: 'hidden' } : undefined}
                        onClick={(e) => {
                          e.stopPropagation()
                          toggle(k.kind)
                        }}
                      >
                        <span className={isOpen ? 'du-tri open' : 'du-tri'} aria-hidden="true" />
                      </button>
                      <i className="du-sw" aria-hidden="true" />
                      <b className="du-ell">{name}</b>
                    </div>
                  </th>
                  <td className="du-c-bar">
                    <Bar hue={hue} width={shareOf(k.size, total)} percent={shareOf(k.size, total)} />
                  </td>
                  <td className="du-r du-num du-c-size">{formatBytes(k.size, lang)}</td>
                  {base && <Delta value={k.delta} />}
                  <td className="du-r du-num du-mut du-c-files">{formatCount(k.files, lang)}</td>
                  <td className="du-c-action">
                    <button
                      type="button"
                      className="du-icobtn"
                      title={t('diskUsage.item.largeFiles')}
                      aria-label={t('diskUsage.kinds.showFiles', { name })}
                      onClick={(e) => {
                        e.stopPropagation()
                        onShowFiles({ dir: record.target, kind: k.kind })
                      }}
                    >
                      <IconImage name="edit-find-symbolic" size={16} />
                    </button>
                  </td>
                </tr>
                {isOpen &&
                  k.exts.map((x) => (
                    <tr key={x.others ? '\n' : x.ext} className="du-child">
                      <th scope="row">
                        <div className="du-cell du-indent">
                          <span className="du-ell">
                            {x.others
                              ? t('diskUsage.kinds.otherExts', { count: x.others, total: formatCount(x.others, lang) })
                              : x.ext
                                ? x.ext
                                : t('diskUsage.kinds.noExt')}
                          </span>
                        </div>
                      </th>
                      <td className="du-c-bar">
                        <Bar hue={hue} width={shareOf(x.size, total)} percent={shareOf(x.size, total)} />
                      </td>
                      <td className="du-r du-num du-c-size">{formatBytes(x.size, lang)}</td>
                      {base && <Delta value={x.delta} />}
                      <td className="du-r du-num du-mut du-c-files">{formatCount(x.files, lang)}</td>
                      <td className="du-c-action" />
                    </tr>
                  ))}
              </Fragment>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
