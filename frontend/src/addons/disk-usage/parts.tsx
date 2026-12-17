// 여러 보기가 함께 쓰는 작은 부품: 막대와 비율, 증가량, 고르기 상자, 받는 중·실패 안내.
import { type ReactNode, useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError } from '../../api/client'
import { useLanguage } from '../../i18n'
import { Cell } from '../common/DataTable'
import { SecurityGate } from '../../security/SecurityGate'
import { type Hue, deltaClass, deltaText, errorKey, percentText } from './model'

// Bar는 비율 막대다. width는 채운 길이(0~100), percent가 있으면 옆에 숫자를 쓴다.
export function Bar({ hue, width, percent }: { hue: Hue; width: number; percent?: number }) {
  const lang = useLanguage()
  return (
    <div className={`du-bar du-k${hue}${percent === undefined ? ' plain' : ''}`}>
      <div className="meter">{width > 0 && <div className="meter-fill" style={{ width: `${width}%` }} />}</div>
      {percent !== undefined && <span>{percentText(percent, lang)}</span>}
    </div>
  )
}

export function Delta({ value }: { value: number | undefined }) {
  const lang = useLanguage()
  return (
    <Cell col="delta" className={deltaClass(value)}>
      {value === undefined ? null : deltaText(value, lang)}
    </Cell>
  )
}

// Failed는 받지 못한 이유와 다시 시도 단추다. 전체 스캔의 결과를 볼 단계를 거치지 않았으면 보안 확인을 보인다.
export function Failed({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const { t } = useTranslation()
  if (error instanceof ApiError && error.code === 'security_required') {
    return <SecurityGate messageKey="diskUsage.security.full" target="elevation" level={error.required} onVerified={onRetry} />
  }
  return (
    <div className="du-center" role="alert">
      <p>{t(errorKey(error))}</p>
      <button type="button" className="addon-button" onClick={onRetry}>
        {t('files.errors.retry')}
      </button>
    </div>
  )
}

export function Spinner({ label }: { label?: string }) {
  return <span className="du-spin" role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} />
}

// Select는 이름표가 안에 든 고르기 상자다.
export function Select({ label, value, onChange, children }: { label: string; value: string; onChange: (v: string) => void; children: ReactNode }) {
  return (
    <label className="du-select">
      <span className="du-mut">{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {children}
      </select>
    </label>
  )
}

// Check는 고르기 상자다. partial이면 일부만 고른 모양이다(속성으로만 줄 수 있다).
export function Check({ checked, partial = false, disabled, label, onChange }: { checked: boolean; partial?: boolean; disabled?: boolean; label: string; onChange: (on: boolean) => void }) {
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = partial
  }, [partial])
  return (
    <input
      ref={ref}
      type="checkbox"
      className="du-check"
      checked={checked}
      disabled={disabled}
      aria-label={label}
      onChange={(e) => onChange(e.target.checked)}
      onClick={(e) => e.stopPropagation()}
    />
  )
}
