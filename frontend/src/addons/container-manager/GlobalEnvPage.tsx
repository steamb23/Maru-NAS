// 전역 환경 변수(OMV compose 플러그인의 global.env). 켜기와 내용을 함께 저장한다.
import type { ParseKeys } from 'i18next'
import { Suspense, lazy, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError } from '../../api/client'
import { IconImage } from '../../icons/IconImage'
import { fetchGlobalEnv, saveGlobalEnv } from './api'
import { useLoad } from './useProjects'

const CodeEditor = lazy(() => import('./CodeEditor').then((m) => ({ default: m.CodeEditor })))

interface Draft {
  enabled: boolean
  body: string
}

// SaveError는 저장 실패 안내다. notApplied면 저장은 했지만 OMV가 compose 모듈을 적용하지 못해 적용 대기로 남았다.
interface SaveError {
  title: ParseKeys
  body?: ParseKeys
  level: 'error' | 'warn'
}

function saveError(err: unknown): SaveError {
  const code = err instanceof ApiError ? err.code : undefined
  if (code === 'compose_not_applied') {
    return { title: 'containerManager.globalEnv.notApplied', body: 'containerManager.error.notApplied', level: 'warn' }
  }
  if (code === 'config_dirty') {
    return { title: 'containerManager.globalEnv.saveFailed', body: 'actions.error.config_dirty', level: 'error' }
  }
  if (code === 'action_busy') {
    return { title: 'containerManager.globalEnv.saveFailed', body: 'actions.error.action_busy', level: 'error' }
  }
  return { title: 'containerManager.globalEnv.saveFailed', level: 'error' }
}

export function GlobalEnvPage({ onDirty }: { onDirty: (dirty: boolean) => void }) {
  const { t } = useTranslation()
  const load = useLoad('global-env', (signal) => fetchGlobalEnv(signal))
  const [saved, setSaved] = useState<Draft | null>(null)
  const [draft, setDraft] = useState<Draft>({ enabled: false, body: '' })
  const [loadedKey, setLoadedKey] = useState('')
  if (load.state.status === 'ready' && load.state.key !== loadedKey) {
    const server = { enabled: load.state.data.enabled, body: load.state.data.body }
    setLoadedKey(load.state.key)
    const edited = saved !== null && (draft.enabled !== saved.enabled || draft.body !== saved.body)
    setSaved(server)
    if (!edited) setDraft(server)
  }
  const dirty = saved !== null && (draft.enabled !== saved.enabled || draft.body !== saved.body)
  useEffect(() => {
    onDirty(dirty)
  }, [onDirty, dirty])
  useEffect(() => () => onDirty(false), [onDirty])

  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<SaveError | null>(null)
  const [savedNote, setSavedNote] = useState(false)
  const [cursor, setCursor] = useState({ line: 1, column: 1 })

  const save = async () => {
    setSaving(true)
    setError(null)
    const sent = draft
    try {
      await saveGlobalEnv(sent.enabled, sent.body)
      setSaved(sent)
      setSavedNote(true)
      load.reload()
    } catch (err) {
      const e = saveError(err)
      // 적용만 못 했으면 저장은 된 것이다.
      if (e.level === 'warn') {
        setSaved(sent)
        load.reload()
      }
      setError(e)
    } finally {
      setSaving(false)
    }
  }

  if (saved === null) {
    return load.state.status === 'error' ? (
      <div className="cmgr-empty">
        <IconImage name="dialog-error-symbolic" size={32} />
        <p className="cmgr-empty-title">{t('containerManager.globalEnv.loadFailed')}</p>
        <button type="button" className="addon-button" onClick={load.reload}>
          {t('containerManager.editor.retry')}
        </button>
      </div>
    ) : (
      <div className="cmgr-empty" role="status">
        <span className="cmgr-spinner" aria-hidden="true" />
      </div>
    )
  }

  return (
    <div className="cmgr-page cmgr-env-page">
      <label className="cmgr-switch-row">
        <input
          type="checkbox"
          className="cmgr-check"
          checked={draft.enabled}
          onChange={(e) => {
            setDraft((d) => ({ ...d, enabled: e.target.checked }))
            setSavedNote(false)
          }}
        />
        <span>
          <span className="cmgr-switch-label">{t('containerManager.globalEnv.enable')}</span>
          <span className="cmgr-hint">{t('containerManager.globalEnv.body')}</span>
        </span>
      </label>
      {error && (
        <div className={`cmgr-notice ${error.level}`} role="alert">
          <IconImage name={error.level === 'warn' ? 'dialog-warning-symbolic' : 'dialog-error-symbolic'} size={16} />
          <div className="cmgr-notice-text">
            <strong>{t(error.title)}</strong>
            {error.body && <span>{t(error.body)}</span>}
          </div>
          <button
            type="button"
            className="cmgr-close"
            aria-label={t('actions.dismiss')}
            title={t('actions.dismiss')}
            onClick={() => setError(null)}
          >
            <IconImage name="window-close-symbolic" size={12} />
          </button>
        </div>
      )}
      <div className={`cmgr-editor-box${draft.enabled ? '' : ' off'}`}>
        <Suspense
          fallback={
            <div className="cmgr-empty" role="status">
              <span className="cmgr-spinner" aria-hidden="true" />
            </div>
          }
        >
          <div className="cmgr-editor-slot">
            <CodeEditor
              value={draft.body}
              onChange={(v) => {
                setDraft((d) => ({ ...d, body: v }))
                setSavedNote(false)
              }}
              language="env"
              ariaLabel={t('containerManager.globalEnv.editorLabel')}
              onCursor={(line, column) => setCursor({ line, column })}
            />
          </div>
        </Suspense>
      </div>
      <div className="cmgr-editor-foot">
        <span className="cmgr-sub cmgr-status-line">
          {t('containerManager.editor.cursor', cursor)} · {t('containerManager.globalEnv.applyHint')}
        </span>
        <span className="cmgr-spacer" />
        {savedNote && !dirty && (
          <span className="cmgr-sub cmgr-saved" role="status">
            {t('containerManager.editor.saved')}
          </span>
        )}
        <button
          type="button"
          className="addon-button"
          disabled={!dirty || saving}
          onClick={() => {
            setDraft(saved)
            setSavedNote(false)
          }}
        >
          {t('containerManager.globalEnv.revert')}
        </button>
        <button type="button" className="addon-button primary" disabled={!dirty || saving} onClick={() => void save()}>
          {saving ? t('containerManager.editor.saving') : t('containerManager.editor.save')}
        </button>
      </div>
    </div>
  )
}
