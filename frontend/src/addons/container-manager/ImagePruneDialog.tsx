// 이미지 모두 지우기 확인 대화상자(시안 I3): 태그 없는 이미지(image prune)와 사용하지 않는 모든 이미지(image prune --all) 중
// 하나를 골라 지운다. 지울 대상은 지금 목록에서 센 값이다.
import type { ParseKeys } from 'i18next'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ComposeImage } from '../../api/types.gen'
import { useLanguage } from '../../i18n'
import { Modal } from '../../shell/Modal'
import { formatBytes } from '../common/format'
import { type PruneMode, imageLabel, pruneCandidates, pruneTotal } from './images'

// 대상 이름을 이만큼까지 보이고 나머지는 수로 줄인다.
const MAX_NAMES = 6

const MODES: readonly { mode: PruneMode; label: ParseKeys; command: string }[] = [
  { mode: 'dangling', label: 'containerManager.images.prune.dangling', command: 'image prune' },
  { mode: 'all', label: 'containerManager.images.prune.all', command: 'image prune --all' },
]

const TITLES: Record<PruneMode, ParseKeys> = {
  dangling: 'containerManager.images.prune.titleDangling',
  all: 'containerManager.images.prune.titleAll',
}

interface Props {
  // mode는 처음 고를 값이다. null이면 닫혀 있다.
  mode: PruneMode | null
  images: readonly ComposeImage[]
  onCancel: () => void
  onConfirm: (mode: PruneMode) => void
}

export function ImagePruneDialog({ mode, images, onCancel, onConfirm }: Props) {
  const { t } = useTranslation()
  const lang = useLanguage()
  const confirmRef = useRef<HTMLButtonElement>(null)
  const [picked, setPicked] = useState<PruneMode>(mode ?? 'dangling')
  // 열 때마다 처음 값으로 돌린다.
  const [openedWith, setOpenedWith] = useState(mode)
  if (mode !== openedWith) {
    setOpenedWith(mode)
    if (mode) setPicked(mode)
  }
  const targets = pruneCandidates(images, picked)
  const names = targets.slice(0, MAX_NAMES).map(imageLabel)
  const more = targets.length - names.length
  const { count, size, sizeAtLeast } = pruneTotal(targets)
  const sizeText = sizeAtLeast
    ? t('containerManager.images.sizeAtLeast', { size: formatBytes(size, lang) })
    : formatBytes(size, lang)

  return (
    <Modal
      open={mode !== null}
      onCancel={onCancel}
      title={t(TITLES[picked])}
      size={{ width: 460 }}
      role="alertdialog"
      initialFocus={confirmRef}
      footer={
        <>
          <button ref={confirmRef} type="button" className="addon-button" onClick={onCancel}>
            {t('dialog.cancel')}
          </button>
          <button type="button" className="addon-button danger" onClick={() => onConfirm(picked)}>
            {t('containerManager.images.prune.action')}
          </button>
        </>
      }
    >
      <div className="cmgr-form">
        <div className="cmgr-img-modes" role="radiogroup" aria-label={t('containerManager.images.prune.kind')}>
          {MODES.map((m) => (
            <label key={m.mode} className="cmgr-img-mode">
              <input type="radio" name="cmgr-img-prune" checked={picked === m.mode} onChange={() => setPicked(m.mode)} />
              <span>{t(m.label)}</span>
              <span className="cmgr-sub cmgr-mono">{m.command}</span>
            </label>
          ))}
        </div>
        <p>
          {targets.length > 0
            ? t('containerManager.images.prune.count', { count, size: sizeText })
            : t('containerManager.images.prune.none')}
        </p>
        {names.length > 0 && (
          <p className="cmgr-confirm-targets cmgr-mono">
            {t('containerManager.images.targets', { names: names.join(', ') })}
            {more > 0 && ` ${t('containerManager.images.more', { count: more })}`}
          </p>
        )}
        <p>{t('containerManager.images.prune.body')}</p>
      </div>
    </Modal>
  )
}
