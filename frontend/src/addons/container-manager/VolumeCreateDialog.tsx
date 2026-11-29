// 새 볼륨 대화상자(시안 V3): 이름, 드라이버(local 고정), 원격 공유 연결(NFS·CIFS)과 Docker에 넘길 옵션 미리보기.
// CIFS 비밀번호는 이 대화상자의 상태에만 두고 닫으면 비운다. 미리보기에서는 가린다.
import type { ParseKeys } from 'i18next'
import { type FormEvent, type ReactNode, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError } from '../../api/client'
import type { ComposeVolume } from '../../api/types.gen'
import { IconImage } from '../../icons/IconImage'
import { Modal } from '../../shell/Modal'
import { actionErrorKey } from '../common/actionErrors'
import {
  EMPTY_VOLUME_FORM,
  type FormError,
  type FormField,
  type RemoteKind,
  type VolumeForm,
  checkVolumeForm,
  dockerOptions,
  volumeInput,
} from './volumes'
import { createVolume } from './volumesApi'

const KINDS: readonly RemoteKind[] = ['nfs', 'cifs']

// 입력칸 글자 수 한도(백엔드 volumes_create.go와 같다).
const MAX_NAME = 128
const MAX_SERVER = 253
const MAX_PATH = 1024
const MAX_SHARE = 80
const MAX_CREDENTIAL = 256
const MAX_OPTIONS = 1024

interface Props {
  open: boolean
  // existing은 지금 있는 볼륨이다(같은 이름은 docker가 새로 만들지 않는다).
  existing: readonly Pick<ComposeVolume, 'name'>[]
  onClose: () => void
  onCreated: (name: string) => void
  // onReload는 볼륨 목록을 다시 받는다(만들기가 끝났는지 모를 때).
  onReload: () => void
}

// Failure는 만들지 못한 이유다. detail은 docker가 남긴 출력(비밀번호는 서버가 가림), message는 docker 출력이 없는 실패의
// 문구 키다(그릴 때 번역해 언어를 바꾸면 바로 바뀐다).
type Failure = { name: string; detail: string | null; message: ParseKeys | null }

export function VolumeCreateDialog({ open, existing, onClose, onCreated, onReload }: Props) {
  const { t } = useTranslation()
  const nameRef = useRef<HTMLInputElement>(null)
  const [form, setForm] = useState<VolumeForm>(EMPTY_VOLUME_FORM)
  const [sending, setSending] = useState(false)
  const [failure, setFailure] = useState<Failure | null>(null)
  // 서버가 같은 이름이 있다고 알린 이름(목록을 받기 전에 다른 곳에서 만든 볼륨).
  const [takenName, setTakenName] = useState<string | null>(null)
  // 열 때와 닫을 때 비운다(비밀번호를 남기지 않는다).
  const [wasOpen, setWasOpen] = useState(open)
  // session은 열고 닫을 때마다 늘어난다. 닫은 뒤에 끝난 요청의 결과는 새로 연 대화상자에 보이지 않는다.
  const [session, setSession] = useState(0)
  if (open !== wasOpen) {
    setWasOpen(open)
    setSession((n) => n + 1)
    setForm(EMPTY_VOLUME_FORM)
    setSending(false)
    setFailure(null)
    setTakenName(null)
  }
  const sessionRef = useRef(session)
  useLayoutEffect(() => {
    sessionRef.current = session
  })

  const names = existing.map((v) => v.name)
  if (takenName) names.push(takenName)
  const check = checkVolumeForm(form, names)
  const set = (patch: Partial<VolumeForm>) => setForm((f) => ({ ...f, ...patch }))
  const preview = dockerOptions(form)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!check.ok || sending) return
    const name = form.name.trim()
    const mine = sessionRef.current
    setSending(true)
    try {
      await createVolume(name, volumeInput(form))
      if (sessionRef.current === mine) onCreated(name)
      else onReload()
    } catch (err) {
      if (sessionRef.current !== mine) {
        onReload()
        return
      }
      const code = err instanceof ApiError && err.code ? err.code : 'unknown'
      if (code === 'compose_name_taken') {
        setTakenName(name)
        onReload()
      } else if (code === 'compose_rejected') {
        setFailure({ name, detail: (err instanceof ApiError && err.detail) || null, message: null })
      } else {
        setFailure({ name, detail: null, message: actionErrorKey(code) })
      }
    } finally {
      if (sessionRef.current === mine) setSending(false)
    }
  }

  const footer = failure ? (
    <>
      <button type="button" className="addon-button" onClick={onReload}>
        {t('containerManager.volumes.create.failed.reload')}
      </button>
      <span className="cmgr-spacer" />
      <button type="button" className="addon-button" onClick={onClose}>
        {t('containerManager.output.close')}
      </button>
      <button type="button" className="addon-button primary" onClick={() => setFailure(null)}>
        {t('containerManager.volumes.create.failed.back')}
      </button>
    </>
  ) : (
    <>
      <button type="button" className="addon-button" onClick={onClose}>
        {t('dialog.cancel')}
      </button>
      <button type="submit" form="cmgr-vol-create" className="addon-button primary" disabled={!check.ok || sending}>
        {sending && <span className="cmgr-spinner small" aria-hidden="true" />}
        {t('containerManager.volumes.create.submit')}
      </button>
    </>
  )

  return (
    <Modal
      open={open}
      onCancel={onClose}
      title={t('containerManager.volumes.create.title')}
      size={{ width: 480 }}
      initialFocus={nameRef}
      footer={footer}
    >
      {failure ? (
        <div className="cmgr-form">
          <div className="cmgr-notice error" role="alert">
            <IconImage name="dialog-error-symbolic" size={16} />
            <span className="cmgr-notice-text">
              {t('containerManager.volumes.create.failed.title', { name: failure.name })}
            </span>
          </div>
          {failure.message ? (
            <p className="cmgr-hint">{t(failure.message)}</p>
          ) : (
            <pre className="cmgr-output selectable cmgr-vol-output" tabIndex={0}>
              {failure.detail ?? t('containerManager.volumes.create.failed.noOutput')}
            </pre>
          )}
        </div>
      ) : (
        <form id="cmgr-vol-create" className="cmgr-form" onSubmit={(e) => void submit(e)}>
          <Field label={t('containerManager.volumes.create.name')} id="name" error={check.errors.name}>
            <input
              ref={nameRef}
              className="cmgr-input cmgr-mono"
              value={form.name}
              autoComplete="off"
              spellCheck={false}
              maxLength={MAX_NAME}
              aria-invalid={check.errors.name !== undefined}
              aria-describedby={check.errors.name ? 'cmgr-vol-name-error' : undefined}
              onChange={(e) => set({ name: e.target.value })}
            />
          </Field>
          <label className="cmgr-field">
            {t('containerManager.volumes.create.driver')}
            <input className="cmgr-input cmgr-mono" value="local" disabled />
          </label>
          <label className="cmgr-vol-check">
            <input
              type="checkbox"
              className="cmgr-check"
              checked={form.remote}
              onChange={(e) => set({ remote: e.target.checked })}
            />
            <span>{t('containerManager.volumes.create.remote')}</span>
          </label>
          {form.remote && (
            <div className="cmgr-vol-remote">
              <div className="cmgr-field">
                <span id="cmgr-vol-kind">{t('containerManager.volumes.create.kind')}</span>
                <div className="cmgr-segments cmgr-vol-kinds" role="group" aria-labelledby="cmgr-vol-kind">
                  {KINDS.map((k) => (
                    <button
                      key={k}
                      type="button"
                      className="cmgr-segment"
                      aria-pressed={form.kind === k}
                      onClick={() => set({ kind: k })}
                    >
                      {t(`containerManager.volumes.create.${k}`)}
                    </button>
                  ))}
                </div>
              </div>
              <Field label={t('containerManager.volumes.create.server')} id="server" error={check.errors.server}>
                <input
                  className="cmgr-input cmgr-mono"
                  value={form.server}
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={MAX_SERVER}
                  aria-invalid={check.errors.server !== undefined}
                  aria-describedby={check.errors.server ? 'cmgr-vol-server-error' : undefined}
                  onChange={(e) => set({ server: e.target.value })}
                />
              </Field>
              {form.kind === 'nfs' ? (
                <Field label={t('containerManager.volumes.create.path')} id="path" error={check.errors.path}>
                  <input
                    className="cmgr-input cmgr-mono"
                    value={form.path}
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={MAX_PATH}
                    aria-invalid={check.errors.path !== undefined}
                    aria-describedby={check.errors.path ? 'cmgr-vol-path-error' : undefined}
                    onChange={(e) => set({ path: e.target.value })}
                  />
                </Field>
              ) : (
                <>
                  <Field label={t('containerManager.volumes.create.share')} id="share" error={check.errors.share}>
                    <input
                      className="cmgr-input cmgr-mono"
                      value={form.share}
                      autoComplete="off"
                      spellCheck={false}
                      maxLength={MAX_SHARE}
                      aria-invalid={check.errors.share !== undefined}
                      aria-describedby={check.errors.share ? 'cmgr-vol-share-error' : undefined}
                      onChange={(e) => set({ share: e.target.value })}
                    />
                  </Field>
                  <Field label={t('containerManager.volumes.create.username')} id="username" error={check.errors.username}>
                    <input
                      className="cmgr-input"
                      value={form.username}
                      autoComplete="off"
                      spellCheck={false}
                      maxLength={MAX_CREDENTIAL}
                      aria-invalid={check.errors.username !== undefined}
                      aria-describedby={check.errors.username ? 'cmgr-vol-username-error' : undefined}
                      onChange={(e) => set({ username: e.target.value })}
                    />
                  </Field>
                  <Field label={t('containerManager.volumes.create.password')} id="password" error={check.errors.password}>
                    <input
                      type="password"
                      className="cmgr-input"
                      value={form.password}
                      autoComplete="new-password"
                      maxLength={MAX_CREDENTIAL}
                      aria-invalid={check.errors.password !== undefined}
                      aria-describedby={check.errors.password ? 'cmgr-vol-password-error' : 'cmgr-vol-password-warning'}
                      onChange={(e) => set({ password: e.target.value })}
                    />
                  </Field>
                  <div className="cmgr-notice warn" id="cmgr-vol-password-warning">
                    <IconImage name="dialog-warning-symbolic" size={16} />
                    <span className="cmgr-notice-text">{t('containerManager.volumes.create.passwordWarning')}</span>
                  </div>
                </>
              )}
              <Field label={t('containerManager.volumes.create.options')} id="options" error={check.errors.options}>
                <input
                  className="cmgr-input cmgr-mono"
                  value={form.options}
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={MAX_OPTIONS}
                  aria-invalid={check.errors.options !== undefined}
                  aria-describedby={check.errors.options ? 'cmgr-vol-options-error' : undefined}
                  onChange={(e) => set({ options: e.target.value })}
                />
              </Field>
              <div className="cmgr-field">
                <span id="cmgr-vol-preview">{t('containerManager.volumes.create.preview')}</span>
                <pre className="cmgr-vol-preview" aria-labelledby="cmgr-vol-preview">
                  {preview.join('\n')}
                </pre>
              </div>
            </div>
          )}
        </form>
      )}
    </Modal>
  )
}

// Field는 이름 붙은 입력칸과, 잘못됐을 때 그 아래의 한 문장이다.
function Field({ label, id, error, children }: { label: string; id: FormField; error?: FormError; children: ReactNode }) {
  const { t } = useTranslation()
  return (
    <>
      <label className="cmgr-field">
        {label}
        {children}
      </label>
      {error && (
        <p id={`cmgr-vol-${id}-error`} className="cmgr-field-error">
          {t(`containerManager.volumes.create.errors.${error}`)}
        </p>
      )}
    </>
  )
}
