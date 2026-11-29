// 새 이미지 받기 대화상자(시안 I3): 이미지 참조 하나를 받아 이미지 받기 작업을 시작한다. 형식이 틀리면 입력칸 아래에 한 문장으로
// 알린다(백엔드도 같은 문법으로 다시 검사한다).
import type { ParseKeys } from 'i18next'
import { type FormEvent, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Modal } from '../../shell/Modal'
import { type ReferenceError, referenceError } from './images'

const ERRORS: Record<Exclude<ReferenceError, 'empty'>, ParseKeys> = {
  uppercase: 'containerManager.images.pullDialog.uppercase',
  tooLong: 'containerManager.images.pullDialog.tooLong',
  invalid: 'containerManager.images.pullDialog.invalid',
}

interface Props {
  open: boolean
  // busy면(서버 작업이 도는 중, 보내는 중) 받기를 누를 수 없다.
  busy: boolean
  // error는 마지막 시작 요청이 실패한 이유다(문구 키).
  error: ParseKeys | null
  onCancel: () => void
  onSubmit: (ref: string) => void
}

export function ImagePullDialog({ open, busy, error, onCancel, onSubmit }: Props) {
  const { t } = useTranslation()
  const inputRef = useRef<HTMLInputElement>(null)
  const [value, setValue] = useState('')
  // 열 때마다 비운다.
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setValue('')
  }
  const problem = referenceError(value)
  const ok = problem === null
  const shownError = value.trim() !== '' && problem !== null && problem !== 'empty' ? ERRORS[problem] : error
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (ok && !busy) onSubmit(value.trim())
  }

  return (
    <Modal
      open={open}
      onCancel={onCancel}
      title={t('containerManager.images.pullDialog.title')}
      size={{ width: 440 }}
      initialFocus={inputRef}
      footer={
        <>
          <button type="button" className="addon-button" onClick={onCancel}>
            {t('dialog.cancel')}
          </button>
          <button type="submit" form="cmgr-img-pull" className="addon-button primary" disabled={!ok || busy}>
            {t('containerManager.images.pullDialog.action')}
          </button>
        </>
      }
    >
      <form id="cmgr-img-pull" className="cmgr-form" onSubmit={submit}>
        <label className="cmgr-field">
          {t('containerManager.images.pullDialog.label')}
          <input
            ref={inputRef}
            className="cmgr-input cmgr-mono"
            value={value}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            maxLength={512}
            placeholder={t('containerManager.images.pullDialog.placeholder')}
            aria-invalid={shownError !== null && value.trim() !== '' && problem !== null}
            aria-describedby="cmgr-img-pull-error"
            onChange={(e) => setValue(e.target.value)}
          />
        </label>
        {shownError && (
          <p id="cmgr-img-pull-error" className="cmgr-hint error" role="alert">
            {t(shownError)}
          </p>
        )}
      </form>
    </Modal>
  )
}
