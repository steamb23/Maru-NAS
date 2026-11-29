// 전역 환경 변수(OMV compose 플러그인의 global.env). 켜기와 내용을 함께 저장한다.
import { Suspense, lazy, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { IconImage } from '../../icons/IconImage'
import { fetchGlobalEnv, saveGlobalEnv } from './api'
import { useLoad } from './useProjects'

const CodeEditor = lazy(() => import('./CodeEditor').then((m) => ({ default: m.CodeEditor })))

interface Draft {
  enabled: boolean
  body: string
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
  const [error, setError] = useState(false)
  const [savedNote, setSavedNote] = useState(false)
  const [cursor, setCursor] = useState({ line: 1, column: 1 })

  const save = async () => {
    setSaving(true)
    setError(false)
    const sent = draft
    try {
      await saveGlobalEnv(sent.enabled, sent.body)
      setSaved(sent)
      setSavedNote(true)
      load.reload()
    } catch {
      setError(true)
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
        <div className="cmgr-notice error" role="alert">
          <IconImage name="dialog-error-symbolic" size={16} />
          <div className="cmgr-notice-text">
            <strong>{t('containerManager.globalEnv.saveFailed')}</strong>
          </div>
          <button
            type="button"
            className="cmgr-close"
            aria-label={t('actions.dismiss')}
            title={t('actions.dismiss')}
            onClick={() => setError(false)}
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
