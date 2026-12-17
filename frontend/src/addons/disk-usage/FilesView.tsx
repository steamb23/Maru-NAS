// 큰 파일 보기: 위치·종류·크기·소유자·이름으로 거른 파일을 큰 것부터 보인다.
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useLanguage } from '../../i18n'
import { IconImage } from '../../icons/IconImage'
import { formatBytes } from '../common/format'
import { FileTable } from './FileTable'
import { KIND_KEYS, SIZE_CHOICES, placeLabel } from './model'
import { Select } from './parts'
import type { FilesPreset, ViewProps } from './result'

// SEARCH_DELAY_MS는 이름을 다 칠 때까지 기다리는 시간이다.
const SEARCH_DELAY_MS = 250

const KINDS = Object.keys(KIND_KEYS) as (keyof typeof KIND_KEYS)[]

// preset은 이 보기를 열 때의 조건이다(다른 보기의 "큰 파일 보기"). 바뀌면 부르는 쪽이 key로 새로 그린다.
export function FilesView({ preset, ...p }: ViewProps & { preset: FilesPreset }) {
  const { t } = useTranslation()
  const lang = useLanguage()
  const [dir, setDir] = useState(preset.dir ?? p.top)
  const [kind, setKind] = useState(preset.kind ?? '')
  const [minSize, setMinSize] = useState(0)
  const [uid, setUid] = useState(preset.uid)
  const [oldest, setOldest] = useState(false)
  const [text, setText] = useState('')
  const [q, setQ] = useState('')
  useEffect(() => {
    const timer = window.setTimeout(() => setQ(text.trim()), SEARCH_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [text])
  // 고를 수 있는 위치: 대상 전체, 폴더 보기에서 들어간 폴더, 이 보기를 연 폴더.
  const places = [...new Set([p.top, p.dir, preset.dir ?? p.top])]
  return (
    <>
      <div className="du-filters">
        <Select label={t('diskUsage.files.place')} value={dir} onChange={setDir}>
          {places.map((d) => (
            <option key={d} value={d}>
              {d === p.top ? t('diskUsage.files.whole', { name: p.topName }) : placeLabel(p.top, p.topName, d)}
            </option>
          ))}
        </Select>
        <Select label={t('diskUsage.files.kind')} value={kind} onChange={setKind}>
          <option value="">{t('diskUsage.files.any')}</option>
          {KINDS.map((k) => (
            <option key={k} value={k}>
              {t(KIND_KEYS[k])}
            </option>
          ))}
        </Select>
        <Select label={t('diskUsage.table.size')} value={String(minSize)} onChange={(v) => setMinSize(Number(v))}>
          {SIZE_CHOICES.map((s) => (
            <option key={s} value={s}>
              {s === 0 ? t('diskUsage.files.any') : t('diskUsage.files.atLeast', { size: formatBytes(s, lang, 0) })}
            </option>
          ))}
        </Select>
        {preset.uid !== undefined && (
          <Select label={t('diskUsage.table.owner')} value={uid === undefined ? '' : String(uid)} onChange={(v) => setUid(v === '' ? undefined : Number(v))}>
            <option value="">{t('diskUsage.files.any')}</option>
            <option value={preset.uid}>{preset.ownerName}</option>
          </Select>
        )}
        <span className="du-spacer" />
        <label className="du-search">
          <IconImage name="edit-find-symbolic" size={16} />
          <input type="search" value={text} placeholder={t('diskUsage.files.search')} aria-label={t('diskUsage.files.search')} onChange={(e) => setText(e.target.value)} />
        </label>
      </div>
      <FileTable {...p} bars oldest={oldest} onOldest={setOldest} query={{ dir, kind, minSize: minSize || undefined, uid, q }} />
    </>
  )
}
