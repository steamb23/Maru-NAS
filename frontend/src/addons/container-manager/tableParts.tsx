// 컨테이너 관리자의 표 부품: 정렬 머리글, 모두 고르기, 진행 중인 작업 줄. 프로젝트 표와 컨테이너 표가 함께 쓴다.
import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import type { Job } from '../../api/types.gen'
import { composeJobHeading, stepProgress } from './jobs'

// SortHeader는 정렬할 수 있는 열 머리글이다. 누르면 그 열로 정렬하고, 같은 열을 다시 누르면 방향을 바꾼다.
export function SortHeader<K extends string>(p: {
  sortKey: K
  label: string
  className?: string
  sort: { key: K; dir: 'asc' | 'desc' }
  // onSort는 누른 열이다. 다음 정렬(방향)은 부르는 쪽이 정한다.
  onSort: (key: K) => void
}) {
  const active = p.sort.key === p.sortKey
  return (
    <th className={p.className} aria-sort={active ? (p.sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
      <button
        type="button"
        className={`cmgr-sort-button${active ? ' sorted' : ''}`}
        onClick={() => p.onSort(p.sortKey)}
      >
        {p.label}
        {active && <span className={`cmgr-sort ${p.sort.dir}`} aria-hidden="true" />}
      </button>
    </th>
  )
}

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
