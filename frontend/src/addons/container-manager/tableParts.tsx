// 컨테이너 관리자의 표 부품: 모두 고르기, 진행 중인 작업 줄. 표는 common/DataTable.tsx다.
import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import type { Job } from '../../api/types.gen'
import { composeJobHeading, stepProgress } from './jobs'

// HeaderCheck는 머리 줄의 모두 고르기다. 일부만 골랐으면 indeterminate로 보인다(속성으로만 줄 수 있다).
export function HeaderCheck(p: { checked: boolean; indeterminate: boolean; disabled: boolean; label: string; onChange: () => void }) {
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = p.indeterminate
  }, [p.indeterminate])
  return (
    <input
      ref={ref}
      type="checkbox"
      className="cmgr-check"
      checked={p.checked}
      disabled={p.disabled}
      aria-label={p.label}
      onChange={p.onChange}
    />
  )
}

// RunningBar는 표 위의 진행 중인 작업 줄이다. 이 창의 작업(compose 명령, 이미지 받기)이면 출력 보기를, 다른 서버
// 작업이면 끝날 때까지 명령을 시작할 수 없다는 안내를 보인다.
export function RunningBar({ current, other, onShowJob }: { current: Job | null; other: Job | null; onShowJob: () => void }) {
  const { t } = useTranslation()
  if (current) {
    const progress = stepProgress(current)
    return (
      <div className="cmgr-during" role="status">
        <span className="cmgr-spinner" aria-hidden="true" />
        <span className="cmgr-during-title">{t(composeJobHeading(current))}</span>
        {progress && <span className="cmgr-sub">{t('containerManager.job.step', progress)}</span>}
        {!current.mine && <span className="cmgr-sub">{t('containerManager.during.owner', { owner: current.owner })}</span>}
        <span className="cmgr-spacer" />
        <button type="button" className="addon-button cmgr-small" onClick={onShowJob}>
          {t('containerManager.during.view')}
        </button>
      </div>
    )
  }
  if (other) {
    return (
      <div className="cmgr-during" role="status">
        <span className="cmgr-spinner" aria-hidden="true" />
        <span className="cmgr-during-title">{t('containerManager.during.other', { owner: other.owner })}</span>
      </div>
    )
  }
  return null
}
