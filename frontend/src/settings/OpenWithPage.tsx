// 설정의 파일 형식 페이지(사용자): 파일 탐색기에서 파일을 두 번 누를 때 열 형식을 확장자마다 정한다. 확장자 없는 파일은
// 늘 맨 위 줄이고, 나머지는 정한 순서대로다. 저장은 탐색기 창과 같은 저장소(files/openWithStore.ts)로 한다.
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { MaxOpenWithRules } from '../api/types.gen'
import { useAuthStore } from '../auth/store'
import { PREVIEW_KINDS, PREVIEW_KIND_KEYS, type PreviewKind, defaultKindOf, isPreviewKind } from '../files/kinds'
import { extLabel, parseExt, ruleFor } from '../files/openWith'
import { useOpenWithStore } from '../files/openWithStore'
import { IconImage } from '../icons/IconImage'
import { SettingsCard, SettingsNotice, SettingsRow, SettingsSection, StoreNotice } from './controls'

// DEFAULT는 연결을 지우는 선택지의 값이다.
const DEFAULT = ''

export function OpenWithPage() {
  const { t } = useTranslation()
  const username = useAuthStore((s) => s.user?.username ?? '')
  const status = useOpenWithStore((s) => s.status)
  const rules = useOpenWithStore((s) => s.rules)
  const saveFailed = useOpenWithStore((s) => s.saveFailed)
  const { set } = useOpenWithStore.getState()
  const ready = status === 'ready'

  useEffect(() => {
    void useOpenWithStore.getState().load(username)
  }, [username])

  const [draft, setDraft] = useState('')
  const [kind, setKind] = useState<PreviewKind>('text')
  const [problem, setProblem] = useState<'invalid' | 'full' | null>(null)

  const add = () => {
    const ext = parseExt(draft)
    if (ext === null) {
      setProblem('invalid')
      return
    }
    if (!set(ext, kind)) {
      setProblem('full')
      return
    }
    setProblem(null)
    setDraft('')
  }

  // options는 형식 선택지다. fallback이 있으면 맨 앞에 "기본값(그 형식)"을 둔다.
  const formatOptions = PREVIEW_KINDS.map((k) => (
    <option key={k} value={k}>
      {t(PREVIEW_KIND_KEYS[k])}
    </option>
  ))
  const noExt = ruleFor(rules, '')
  const listed = rules.filter((r) => r.ext !== '' && isPreviewKind(r.viewer))

  return (
    <>
      <StoreNotice status={status} saveFailed={saveFailed} />

      <SettingsSection title={t('settings.openWith.title')} description={t('settings.openWith.desc')}>
        <SettingsCard>
          <SettingsRow label={t('settings.openWith.noExtension')} description={t('settings.openWith.noExtensionDesc')}>
            <select
              className="settings-select"
              aria-label={t('settings.openWith.formatFor', { ext: extLabel('', t) })}
              value={noExt ?? DEFAULT}
              disabled={!ready}
              onChange={(e) => set('', isPreviewKind(e.target.value) ? e.target.value : null)}
            >
              <option value={DEFAULT}>{t('settings.openWith.defaultNone')}</option>
              {formatOptions}
            </select>
          </SettingsRow>
          {listed.map((r) => {
            const fallback = defaultKindOf(`x.${r.ext}`)
            return (
              <SettingsRow
                key={r.ext}
                label={<span className="openwith-ext">{extLabel(r.ext, t)}</span>}
                description={
                  fallback ? t('settings.openWith.builtIn', { format: t(PREVIEW_KIND_KEYS[fallback]) }) : t('settings.openWith.builtInNone')
                }
              >
                <div className="openwith-controls">
                  <select
                    className="settings-select"
                    aria-label={t('settings.openWith.formatFor', { ext: extLabel(r.ext, t) })}
                    value={r.viewer}
                    disabled={!ready}
                    onChange={(e) => {
                      if (isPreviewKind(e.target.value)) set(r.ext, e.target.value)
                    }}
                  >
                    {formatOptions}
                  </select>
                  <button
                    type="button"
                    className="addon-button openwith-remove"
                    aria-label={t('settings.openWith.remove', { ext: extLabel(r.ext, t) })}
                    title={t('settings.openWith.remove', { ext: extLabel(r.ext, t) })}
                    disabled={!ready}
                    onClick={() => set(r.ext, null)}
                  >
                    <IconImage name="edit-delete-symbolic" size={16} />
                  </button>
                </div>
              </SettingsRow>
            )
          })}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t('settings.openWith.add')}>
        <SettingsCard>
          <SettingsRow label={t('settings.openWith.ext')} description={t('settings.openWith.extDesc', { max: MaxOpenWithRules })}>
            <form
              className="openwith-controls"
              onSubmit={(e) => {
                e.preventDefault()
                add()
              }}
            >
              <input
                className="settings-input openwith-input"
                value={draft}
                placeholder="log"
                aria-label={t('settings.openWith.ext')}
                aria-invalid={problem === 'invalid'}
                disabled={!ready}
                onChange={(e) => {
                  setDraft(e.target.value)
                  setProblem(null)
                }}
              />
              <select
                className="settings-select"
                aria-label={t('settings.openWith.format')}
                value={kind}
                disabled={!ready}
                onChange={(e) => {
                  if (isPreviewKind(e.target.value)) setKind(e.target.value)
                }}
              >
                {formatOptions}
              </select>
              <button type="submit" className="addon-button primary" disabled={!ready || draft.trim() === ''}>
                {t('settings.openWith.addButton')}
              </button>
            </form>
          </SettingsRow>
          {problem && (
            <SettingsNotice tone="error">{t(problem === 'invalid' ? 'settings.openWith.invalid' : 'settings.openWith.full', { max: MaxOpenWithRules })}</SettingsNotice>
          )}
        </SettingsCard>
      </SettingsSection>
    </>
  )
}
