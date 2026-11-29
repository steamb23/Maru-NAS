// 새 프로젝트 대화상자(시안 M): 이름과 설명을 받고 편집기를 연다. 파일은 편집기에서 만들기를 눌러야 생긴다.
import { type FormEvent, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ComposeProject } from '../../api/types.gen'
import { Modal } from '../../shell/Modal'
import { nameTaken, validDescription, validName } from './projects'

interface Props {
  open: boolean
  projects: readonly Pick<ComposeProject, 'name'>[]
  onCancel: () => void
  onSubmit: (name: string, description: string) => void
}

export function NewProjectDialog({ open, projects, onCancel, onSubmit }: Props) {
  const { t } = useTranslation()
  const nameRef = useRef<HTMLInputElement>(null)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  // 열 때마다 비운다.
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setName('')
      setDescription('')
    }
  }

  const nameOK = validName(name)
  const taken = nameOK && nameTaken(projects, name)
  const descOK = validDescription(description)
  const ok = nameOK && !taken && descOK
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (ok) onSubmit(name, description.trim())
  }

  const nameHint = taken ? 'containerManager.newProject.nameTaken' : 'containerManager.newProject.nameHint'
  const nameError = name !== '' && (!nameOK || taken)

  return (
    <Modal
      open={open}
      onCancel={onCancel}
      title={t('containerManager.newProject.title')}
      size={{ width: 420 }}
      initialFocus={nameRef}
      footer={
        <>
          <button type="button" className="addon-button" onClick={onCancel}>
            {t('dialog.cancel')}
          </button>
          <button type="submit" form="cmgr-new-project" className="addon-button primary" disabled={!ok}>
            {t('containerManager.newProject.next')}
          </button>
        </>
      }
    >
      <form id="cmgr-new-project" className="cmgr-form" onSubmit={submit}>
        <label className="cmgr-field">
          {t('containerManager.newProject.name')}
          <input
            ref={nameRef}
            className="cmgr-input"
            value={name}
            autoComplete="off"
            spellCheck={false}
            maxLength={64}
            aria-invalid={nameError}
            aria-describedby="cmgr-new-project-name-hint"
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <p id="cmgr-new-project-name-hint" className={`cmgr-hint${nameError ? ' error' : ''}`}>
          {t(nameHint)}
        </p>
        <label className="cmgr-field">
          {t('containerManager.newProject.description')}
          <input
            className="cmgr-input"
            value={description}
            maxLength={512}
            aria-invalid={!descOK}
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>
      </form>
    </Modal>
  )
}
