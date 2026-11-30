// compose 파일 편집기(시안 E: 창 전체, 구문 강조 E2). 이름·설명, 파일 탭(compose.yml, .env, override), 편집기,
// 필요할 때만 여는 도움말, 저장 거절 안내, 상태 줄과 단추. 편집기(CodeMirror)는 이 화면을 처음 열 때 받는다.
import { type KeyboardEvent, Suspense, lazy, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ParseKeys } from 'i18next'
import { ApiError } from '../../api/client'
import type { ComposeFileInput, ComposeProject } from '../../api/types.gen'
import { IconImage } from '../../icons/IconImage'
import type { CodeEditorHandle, EditorLanguage } from './CodeEditor'
import { createProject, fetchFile, saveProject } from './api'
import {
  type Draft,
  type FileTab,
  NEW_BODY,
  type RejectMark,
  dirtyDraft,
  dirtyTabs,
  rejectMark,
  stateBadges,
  validDescription,
} from './projects'
import { useLoad } from './useProjects'

const CodeEditor = lazy(() => import('./CodeEditor').then((m) => ({ default: m.CodeEditor })))

const TABS: readonly FileTab[] = ['body', 'env', 'override']

const TAB_LABELS: Record<FileTab, ParseKeys> = {
  body: 'containerManager.editor.tabs.body',
  env: 'containerManager.editor.tabs.env',
  override: 'containerManager.editor.tabs.override',
}

const TAB_LANGUAGES: Record<FileTab, EditorLanguage> = { body: 'yaml', env: 'env', override: 'yaml' }

export type EditorMode = { kind: 'edit'; uuid: string } | { kind: 'new'; name: string; description: string }

interface Target {
  uuid: string
  name: string
}

interface Props {
  mode: EditorMode
  // project는 고친 프로젝트의 목록 행이다(상태 표시). 새 프로젝트면 null이다.
  project: ComposeProject | null
  // busy면 서버 작업이 진행 중이라 저장 후 올리기를 할 수 없다.
  busy: boolean
  onDirty: (dirty: boolean) => void
  onBack: () => void
  onCreated: (uuid: string) => void
  onSaved: () => void
  // onUp은 저장한 프로젝트를 올리는 작업을 시작한다(확인 없이). 작업 보기가 열린다.
  onUp: (target: Target) => Promise<boolean>
  onCheck: (target: Target) => void
}

// SaveError는 저장하지 못한 이유다. rejected는 OMV가 docker compose config로 검사해 거절한 것이다.
type SaveError =
  | { kind: 'rejected'; detail: string; mark: RejectMark | null }
  | { kind: 'taken' }
  | { kind: 'other'; key: ParseKeys }

function saveErrorOf(err: unknown, overrideEmpty: boolean): SaveError {
  if (err instanceof ApiError) {
    if (err.code === 'compose_rejected') {
      const detail = err.detail ?? ''
      return { kind: 'rejected', detail, mark: rejectMark(detail, overrideEmpty) }
    }
    if (err.code === 'compose_name_taken') return { kind: 'taken' }
    if (err.code === 'action_timeout') return { kind: 'other', key: 'actions.error.action_timeout' }
    if (err.code === 'action_busy') return { kind: 'other', key: 'actions.error.action_busy' }
    if (err.code === 'omv_error' || err.code === 'omv_unavailable') return { kind: 'other', key: 'actions.error.omv_error' }
  }
  return { kind: 'other', key: 'containerManager.editor.saveFailed' }
}

export function EditorPage(props: Props) {
  const { mode } = props
  const { t } = useTranslation()
  const load = useLoad(mode.kind === 'edit' ? `file:${mode.uuid}` : 'new', (signal) =>
    mode.kind === 'edit' ? fetchFile(mode.uuid, signal) : Promise.resolve(null),
  )
  const name = mode.kind === 'edit' ? (load.state.status === 'ready' ? load.state.data?.name ?? '' : props.project?.name ?? '') : mode.name

  const blank: Draft =
    mode.kind === 'new'
      ? { description: mode.description, body: NEW_BODY, env: '', override: '' }
      : { description: '', body: '', env: '', override: '' }
  const [saved, setSaved] = useState<Draft>(blank)
  const [draft, setDraft] = useState<Draft>(blank)
  // 받은 내용을 넣은 요청(useLoad의 key). 다시 받으면(저장한 뒤) 서버 내용을 다시 넣는다.
  const [loadedKey, setLoadedKey] = useState(mode.kind === 'new' ? load.state.key : '')
  if (mode.kind === 'edit' && load.state.status === 'ready' && load.state.data && load.state.key !== loadedKey) {
    const d = load.state.data
    const server: Draft = { description: d.description, body: d.body, env: d.env, override: d.override }
    setLoadedKey(load.state.key)
    setSaved(server)
    // 다시 받는 동안 고친 내용은 남긴다. 고치지 않았으면 OMV가 바꿔 저장한 내용(자리 표시자 등)을 보인다.
    if (!dirtyDraft(draft, saved)) setDraft(server)
  }
  const ready = mode.kind === 'new' || loadedKey !== ''
  const dirty = mode.kind === 'new' || dirtyDraft(draft, saved)
  const changed = dirtyTabs(draft, saved)

  const { onDirty } = props
  useEffect(() => {
    onDirty(ready && dirty)
  }, [onDirty, ready, dirty])
  useEffect(() => () => onDirty(false), [onDirty])

  const [tab, setTab] = useState<FileTab>('body')
  // 한 번 연 탭의 편집기는 남겨 둔다(되돌리기 기록이 탭마다 따로 남는다).
  const [visited, setVisited] = useState<ReadonlySet<FileTab>>(new Set(['body']))
  const showTab = (next: FileTab) => {
    setTab(next)
    setVisited((v) => (v.has(next) ? v : new Set([...v, next])))
  }
  const handles = useRef<Partial<Record<FileTab, CodeEditorHandle | null>>>({})
  const [cursor, setCursor] = useState({ line: 1, column: 1 })
  const [helpOpen, setHelpOpen] = useState(false)
  const [saving, setSaving] = useState<'save' | 'up' | null>(null)
  const [error, setError] = useState<SaveError | null>(null)
  const [savedNote, setSavedNote] = useState(false)
  // 거절 문구의 줄로 가기. 그 탭의 편집기가 아직 보이지 않으면(다른 탭, 받는 중) 핸들이 이어질 때 한다.
  const gotoRef = useRef<RejectMark | null>(null)

  const edit = (key: keyof Draft, value: string) => {
    setDraft((d) => ({ ...d, [key]: value }))
    setSavedNote(false)
  }

  const descOK = validDescription(draft.description)
  const bodyOK = draft.body.trim() !== ''
  const canSave = ready && saving === null && descOK && bodyOK && (mode.kind === 'new' || dirty)

  // 거절 안내의 줄로 가기.
  const gotoMark = (mark: RejectMark) => {
    const h = handles.current[mark.tab]
    if (tab === mark.tab && h) {
      h.gotoLine(mark.line)
      return
    }
    gotoRef.current = mark
    showTab(mark.tab)
  }

  const save = async (andUp: boolean) => {
    setSaving(andUp ? 'up' : 'save')
    setError(null)
    const sent = draft
    const input: ComposeFileInput = {
      description: sent.description,
      body: sent.body,
      env: sent.env,
      override: sent.override,
    }
    try {
      if (mode.kind === 'new') {
        const uuid = await createProject({ ...input, name: mode.name })
        onDirty(false)
        if (andUp) await props.onUp({ uuid, name: mode.name })
        props.onCreated(uuid)
        return
      }
      await saveProject(mode.uuid, input)
      setSaved(sent)
      setSavedNote(true)
      props.onSaved()
      load.reload()
      if (andUp) await props.onUp({ uuid: mode.uuid, name })
    } catch (err) {
      const e = saveErrorOf(err, sent.override === '')
      setError(e)
      if (e.kind === 'rejected' && e.mark) gotoMark(e.mark)
    } finally {
      setSaving(null)
    }
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 's') {
      e.preventDefault()
      if (canSave) void save(false)
    }
  }

  const target = mode.kind === 'edit' ? { uuid: mode.uuid, name } : null
  const mark = error?.kind === 'rejected' ? error.mark : null

  return (
    <div className="cmgr-editor-page" onKeyDown={onKeyDown}>
      <div className="cmgr-editor-head">
        <button type="button" className="cmgr-tool" onClick={props.onBack}>
          <IconImage name="go-previous-symbolic" size={16} />
          {t('containerManager.nav.projects')}
        </button>
        <h2 className="cmgr-editor-title">
          {mode.kind === 'edit' ? t('containerManager.editor.titleEdit', { name }) : t('containerManager.editor.titleNew')}
        </h2>
        {ready && mode.kind === 'edit' && dirty && <span className="cmgr-sub">{t('containerManager.editor.dirty')}</span>}
        {savedNote && !dirty && (
          <span className="cmgr-sub cmgr-saved" role="status">
            {t('containerManager.editor.saved')}
          </span>
        )}
        <span className="cmgr-spacer" />
        {props.project && (
          <span className="cmgr-states row">
            {stateBadges(props.project).map((b) => (
              <span key={b.kind} className={`cmgr-state${b.level === 'warn' ? ' level-warn' : ''}`}>
                {b.level !== 'none' && <span className={`status-dot ${b.level}`} aria-hidden="true" />}
                {t(`containerManager.state.${b.kind}`, { count: b.count })}
              </span>
            ))}
          </span>
        )}
      </div>

      {mode.kind === 'edit' && !ready ? (
        load.state.status === 'error' ? (
          <div className="cmgr-empty">
            <IconImage name="dialog-error-symbolic" size={32} />
            <p className="cmgr-empty-title">{t('containerManager.editor.loadFailed')}</p>
            <button type="button" className="addon-button" onClick={load.reload}>
              {t('containerManager.editor.retry')}
            </button>
          </div>
        ) : (
          <div className="cmgr-empty" role="status">
            <span className="cmgr-spinner" aria-hidden="true" />
            <p className="cmgr-empty-body">{t('containerManager.editor.loading')}</p>
          </div>
        )
      ) : (
        <div className={`cmgr-editor-main${helpOpen ? ' with-help' : ''}`}>
          <div className="cmgr-editor-col">
            <div className="cmgr-fields">
              <label className="cmgr-field">
                {t('containerManager.editor.name')}
                <input className="cmgr-input" value={name} disabled />
              </label>
              <label className="cmgr-field">
                {t('containerManager.editor.description')}
                <input
                  className="cmgr-input"
                  value={draft.description}
                  aria-invalid={!descOK}
                  maxLength={512}
                  onChange={(e) => edit('description', e.target.value)}
                />
                {!descOK && <span className="cmgr-field-error">{t('containerManager.editor.descriptionInvalid')}</span>}
              </label>
            </div>

            <div className="cmgr-filetabs-row">
              <div className="cmgr-filetabs" role="tablist" aria-label={t('containerManager.editor.files')}>
                {TABS.map((x) => (
                  <button
                    key={x}
                    type="button"
                    role="tab"
                    className="cmgr-filetab"
                    aria-selected={tab === x}
                    onClick={() => showTab(x)}
                  >
                    {t(TAB_LABELS[x])}
                    {changed.has(x) && (
                      <span className="cmgr-dirty" role="img" aria-label={t('containerManager.editor.changed')} />
                    )}
                  </button>
                ))}
              </div>
              <span className="cmgr-spacer" />
              <button
                type="button"
                className="cmgr-tool"
                onClick={() => handles.current[tab]?.openSearch()}
                title={t('containerManager.editor.findHint')}
              >
                <IconImage name="edit-find-symbolic" size={16} />
                <span className="cmgr-tool-label">{t('containerManager.editor.find')}</span>
              </button>
              <button
                type="button"
                className={`cmgr-tool${helpOpen ? ' pressed' : ''}`}
                aria-pressed={helpOpen}
                onClick={() => setHelpOpen((v) => !v)}
              >
                <IconImage name="dialog-question-symbolic" size={16} />
                <span className="cmgr-tool-label">{t('containerManager.editor.help')}</span>
              </button>
            </div>

            {error && (
              <div className="cmgr-notice error" role="alert">
                <IconImage name="dialog-error-symbolic" size={16} />
                <div className="cmgr-notice-text">
                  {error.kind === 'rejected' && (
                    <>
                      <strong>{t('containerManager.editor.rejected')}</strong>
                      {error.detail && <pre className="cmgr-reject selectable">{error.detail}</pre>}
                    </>
                  )}
                  {error.kind === 'taken' && <strong>{t('containerManager.editor.nameTaken')}</strong>}
                  {error.kind === 'other' && <strong>{t(error.key)}</strong>}
                </div>
                {mark && (
                  <button type="button" className="addon-button cmgr-small" onClick={() => gotoMark(mark)}>
                    {t('containerManager.editor.gotoLine', { line: mark.line })}
                  </button>
                )}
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

            <div className="cmgr-editor-box">
              <Suspense
                fallback={
                  <div className="cmgr-empty" role="status">
                    <span className="cmgr-spinner" aria-hidden="true" />
                  </div>
                }
              >
                {TABS.filter((x) => visited.has(x)).map((x) => (
                  <div key={x} className="cmgr-editor-slot" hidden={tab !== x} role="tabpanel">
                    <CodeEditor
                      value={draft[x]}
                      onChange={(v) => edit(x, v)}
                      language={TAB_LANGUAGES[x]}
                      ariaLabel={t('containerManager.editor.editorLabel', { file: t(TAB_LABELS[x]) })}
                      errorLine={mark?.tab === x ? mark.line : null}
                      onCursor={(line, column) => setCursor({ line, column })}
                      handle={(h) => {
                        handles.current[x] = h
                        const want = gotoRef.current
                        if (h && want?.tab === x && tab === x) {
                          gotoRef.current = null
                          h.gotoLine(want.line)
                        }
                      }}
                    />
                  </div>
                ))}
              </Suspense>
            </div>
            {!bodyOK && tab === 'body' && <p className="cmgr-field-error">{t('containerManager.editor.emptyBody')}</p>}

            <div className="cmgr-editor-foot">
              <span className="cmgr-sub cmgr-status-line">
                {t('containerManager.editor.cursor', cursor)} ·{' '}
                {t(TAB_LANGUAGES[tab] === 'yaml' ? 'containerManager.editor.langYaml' : 'containerManager.editor.langEnv')}{' '}
                · <kbd className="cmgr-kbd">Tab</kbd> {t('containerManager.editor.tabHint')}
              </span>
              <span className="cmgr-spacer" />
              <button type="button" className="addon-button" onClick={props.onBack}>
                {t('containerManager.editor.cancel')}
              </button>
              {target && (
                <button
                  type="button"
                  className="addon-button"
                  disabled={dirty || saving !== null}
                  title={dirty ? t('containerManager.editor.checkDirty') : undefined}
                  onClick={() => props.onCheck(target)}
                >
                  {t('containerManager.editor.check')}
                </button>
              )}
              <button type="button" className="addon-button" disabled={!canSave} onClick={() => void save(false)}>
                {saving === 'save'
                  ? t('containerManager.editor.saving')
                  : t(mode.kind === 'new' ? 'containerManager.editor.create' : 'containerManager.editor.save')}
              </button>
              <button
                type="button"
                className="addon-button primary"
                disabled={props.busy || !ready || saving !== null || !descOK || !bodyOK}
                title={props.busy ? t('containerManager.command.busy') : undefined}
                onClick={() => void save(true)}
              >
                {saving === 'up'
                  ? t('containerManager.editor.saving')
                  : t(mode.kind === 'new' ? 'containerManager.editor.createUp' : 'containerManager.editor.saveUp')}
              </button>
            </div>
          </div>
          {helpOpen && <HelpPanel onClose={() => setHelpOpen(false)} />}
        </div>
      )}
    </div>
  )
}

// HELP_ITEMS는 OMV가 compose 파일을 저장할 때 바꾸는 값이다(compose 플러그인 8.2의 renderBody). 값 자체는 번역하지 않는다.
const HELP_ITEMS: readonly { token: string; key: ParseKeys }[] = [
  { token: 'CHANGE_TO_COMPOSE_DATA_PATH', key: 'containerManager.help.dataPath' },
  { token: 'CHANGE_TO_COMPOSE_NAME', key: 'containerManager.help.name' },
  { token: '${{ sf:"…" }}', key: 'containerManager.help.sf' },
  { token: '${{ uid:"…" }}', key: 'containerManager.help.uid' },
  { token: '${{ gid:"…" }}', key: 'containerManager.help.gid' },
  { token: '${{ tz }}', key: 'containerManager.help.tz' },
  { token: '${{ nfp: 8080 }}', key: 'containerManager.help.nfp' },
]

function HelpPanel({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation()
  return (
    <aside className="cmgr-help" aria-label={t('containerManager.editor.help')}>
      <div className="cmgr-help-head">
        <h3 className="cmgr-help-title">{t('containerManager.help.title')}</h3>
        <button
          type="button"
          className="cmgr-close"
          aria-label={t('containerManager.help.close')}
          title={t('containerManager.help.close')}
          onClick={onClose}
        >
          <IconImage name="window-close-symbolic" size={12} />
        </button>
      </div>
      <dl className="cmgr-help-list">
        {HELP_ITEMS.map((x) => (
          <div key={x.token}>
            <dt className="cmgr-mono selectable">{x.token}</dt>
            <dd className="cmgr-sub">{t(x.key)}</dd>
          </div>
        ))}
      </dl>
      <p className="cmgr-hint">{t('containerManager.help.vars')}</p>
      <p className="cmgr-hint">{t('containerManager.help.apply')}</p>
    </aside>
  )
}
