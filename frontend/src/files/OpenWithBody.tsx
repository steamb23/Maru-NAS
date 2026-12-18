// "기본 연결 바꾸기" 대화상자의 제목과 내용. 확장자 하나(확장자 없음 포함)를 두 번 누를 때 열 형식을 고른다. 기본값은
// 확장자로 정한 보기다(없으면 정보 패널). 저장은 부른 쪽이 openWithStore로 한다.
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { IconImage } from '../icons/IconImage'
import { VIEWER_FORMATS } from '../viewer/formats'
import { PREVIEW_KINDS, PREVIEW_KIND_KEYS, type PreviewKind } from './kinds'
import { targetLabel } from './openWith'

// DEFAULT는 연결을 지우고 기본 보기로 돌아가는 선택이다.
const DEFAULT = 'default'
type Choice = PreviewKind | typeof DEFAULT

interface Props {
  ext: string
  // current는 지금 정한 연결이고 fallback은 확장자로 정한 기본 보기다(없으면 null).
  current: PreviewKind | null
  fallback: PreviewKind | null
  onDone: (kind: PreviewKind | null) => void
  onCancel: () => void
}

export function OpenWithBody({ ext, current, fallback, onDone, onCancel }: Props) {
  const { t } = useTranslation()
  const [choice, setChoice] = useState<Choice>(current ?? DEFAULT)
  const name = useId()
  const option = (value: Choice, icon: Parameters<typeof IconImage>[0]['name'], label: string, sub?: string) => (
    <label key={value} className={value === choice ? 'files-openwith-choice sel' : 'files-openwith-choice'}>
      <input type="radio" name={name} checked={value === choice} onChange={() => setChoice(value)} />
      <IconImage name={icon} size={16} />
      <span>
        <b>{label}</b>
        {sub && <span className="files-openwith-sub">{sub}</span>}
      </span>
    </label>
  )
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        onDone(choice === DEFAULT ? null : choice)
      }}
    >
      <div className="files-openwith" role="radiogroup" aria-label={t('files.openWith.label')}>
        <p>{t('files.openWith.message', { target: targetLabel(ext, t) })}</p>
        {option(
          DEFAULT,
          'view-refresh-symbolic',
          t('files.openWith.default'),
          fallback ? t('files.openWith.defaultIs', { format: t(PREVIEW_KIND_KEYS[fallback]) }) : t('files.openWith.defaultNone'),
        )}
        {PREVIEW_KINDS.map((kind) => option(kind, VIEWER_FORMATS[kind].icon, t(PREVIEW_KIND_KEYS[kind])))}
      </div>
      <div className="modal-buttons">
        <button type="button" className="addon-button" onClick={onCancel}>
          {t('dialog.cancel')}
        </button>
        <button type="submit" className="addon-button primary">
          {t('files.openWith.save')}
        </button>
      </div>
    </form>
  )
}

// OpenWithTitle은 대화상자 제목이다. 명령형으로 여는 대화상자라 번역 훅을 쓰는 컴포넌트로 그린다.
export function OpenWithTitle({ ext }: { ext: string }) {
  const { t } = useTranslation()
  return <>{t('files.openWith.title', { target: targetLabel(ext, t) })}</>
}
