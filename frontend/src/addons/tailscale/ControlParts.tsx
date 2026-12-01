// 경로·설정 페이지가 함께 쓰는 조각: 바꿀 수 없는 이유 안내, 바뀐 설정 표시, 아래쪽 적용 막대.
import { useTranslation } from 'react-i18next'
import { effective, exitConflict, validHostname } from './settings'
import type { Control } from './useControl'

// ReadOnlyBanner는 이 세션이 Tailscale을 바꿀 수 없을 때 이유를 보인다.
export function ReadOnlyBanner({ control }: { control: Control }) {
  const { t } = useTranslation()
  if (!control.block) return null
  return (
    <p className="addon-banner notice" role="status">
      {t(control.block)}
    </p>
  )
}

// ChangedMark는 초안에서 바뀐 설정 이름 옆의 점이다.
export function ChangedMark() {
  const { t } = useTranslation()
  return (
    <span className="ts-changed" title={t('tailscale.draft.changed')}>
      <span className="ts-visually-hidden">{t('tailscale.draft.changed')}</span>
    </span>
  )
}

// PendingBar는 바뀐 설정이 있거나 적용하는 동안 페이지 아래에 보인다. 초안이 백엔드가 거절할 값이면 적용을 막는다.
export function PendingBar({ control }: { control: Control }) {
  const { t } = useTranslation()
  const { prefs, draft, busy } = control
  const count = control.changed.size
  const applying = busy === 'apply' || busy === 'settle'
  if (!prefs || (count === 0 && !applying)) return null
  const invalid = !validHostname(effective(prefs, draft, 'hostname')) || exitConflict(prefs, draft)
  return (
    <div className="ts-pending" role="region" aria-label={t('tailscale.draft.label')}>
      <span className="ts-pending-text" role="status">
        {applying && <span className="ts-spinner" aria-hidden="true" />}
        {applying ? t('tailscale.draft.applying') : t('tailscale.draft.count', { count })}
      </span>
      <span className="ts-spacer" />
      <button type="button" className="addon-button" disabled={busy !== null} onClick={control.revert}>
        {t('tailscale.draft.revert')}
      </button>
      <button type="button" className="addon-button primary" disabled={control.disabled || invalid} onClick={control.apply}>
        {t('tailscale.draft.apply')}
      </button>
    </div>
  )
}
