// 작업 보기(시안 T): compose 명령·이미지 받기 작업의 머리말, 실패 안내, 프로젝트·이미지(단계)별 결과, 출력, 바닥 줄
// (시각, 출력 복사, 실패한 프로젝트 편집, 닫기). 창을 닫아도 작업은 서버에서 끝까지 가고 결과는 알림으로 온다.
import type { ParseKeys } from 'i18next'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ComposeProject, Job, JobStep } from '../../api/types.gen'
import { useLanguage } from '../../i18n'
import { IconImage } from '../../icons/IconImage'
import type { IconName } from '../../icons/resolver'
import { CopyButton } from '../../shell/CopyButton'
import { formatTime } from '../common/format'
import { type OutputBuffer, elapsedSeconds, formatElapsed } from '../common/jobOutput'
import { composeJobHeading } from './jobs'
import { STEP_STATES } from './labels'
import { failedSteps, lineKind, stepSeconds } from './projects'

// 진행 중 경과 시간을 다시 그리는 간격.
const TICK_MS = 1_000

function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!on) return
    const timer = window.setInterval(() => setNow(Date.now()), TICK_MS)
    return () => window.clearInterval(timer)
  }, [on])
  return now
}

// REASONS는 작업 전체의 실패·모름 이유다(compose 명령의 실패는 실패한 프로젝트 이름으로 따로 알린다).
const REASONS: Partial<Record<NonNullable<Job['code']>, ParseKeys>> = {
  start_failed: 'containerManager.job.reason.startFailed',
  job_failed: 'containerManager.job.reason.jobFailed',
  job_lost: 'containerManager.job.reason.jobLost',
  job_reboot: 'containerManager.job.reason.jobReboot',
  job_timeout: 'containerManager.job.reason.jobTimeout',
}

// 진행 중인 단계는 도는 표시를, 기다리는 단계는 흐린 점을 그린다.
const STEP_ICONS: Record<Exclude<JobStep['state'], 'running' | 'pending'>, IconName> = {
  succeeded: 'process-completed-symbolic',
  failed: 'dialog-error-symbolic',
  unknown: 'dialog-warning-symbolic',
  skipped: 'list-remove-symbolic',
}

interface Props {
  job: Job | null
  // pending이면 방금 시작해 아직 작업 목록에 없다.
  pending: boolean
  output: OutputBuffer | null
  waiting: boolean
  projects: readonly ComposeProject[]
  onBack: () => void
  onEdit: (p: ComposeProject) => void
}

export function JobPage({ job, pending, output, waiting, projects, onBack, onEdit }: Props) {
  const { t } = useTranslation()
  const lang = useLanguage()
  const running = job?.state === 'running'
  const now = useNow(running)

  // 이미지 받기는 이미지 보기에서 시작하므로 그리로 돌아간다(작업 보기를 닫으면 그 아래 화면이 보인다).
  const images = job?.kind === 'image-pull'
  const head = (title: string, sub?: string) => (
    <div className="cmgr-editor-head">
      <button type="button" className="cmgr-tool" onClick={onBack}>
        <IconImage name="go-previous-symbolic" size={16} />
        {t(images ? 'containerManager.nav.images' : 'containerManager.nav.projects')}
      </button>
      <h2 className="cmgr-editor-title">{title}</h2>
      {sub && <span className="cmgr-sub">{sub}</span>}
    </div>
  )

  if (!job) {
    return (
      <div className="cmgr-job-page">
        {head(t('containerManager.job.title'))}
        <div className="cmgr-empty" role="status">
          {pending && <span className="cmgr-spinner" aria-hidden="true" />}
          <p className="cmgr-empty-body">{t(pending ? 'containerManager.job.starting' : 'containerManager.job.none')}</p>
        </div>
      </div>
    )
  }

  const steps = job.steps ?? []
  const failed = failedSteps(job)
  const firstFailed = !images && failed.length > 0 ? projects.find((p) => p.name === failed[0]) ?? null : null
  const reason = job.code && job.code !== 'compose_failed' && job.code !== 'image_pull_failed' ? REASONS[job.code] : undefined
  const elapsed = formatElapsed(elapsedSeconds(job, now), lang)
  const foot = job.endedAt
    ? t('containerManager.job.ended', { end: formatTime(job.endedAt, lang), owner: job.owner, elapsed })
    : t('containerManager.job.started', { start: formatTime(job.startedAt, lang), owner: job.owner, elapsed })

  return (
    <div className="cmgr-job-page">
      {head(
        t(composeJobHeading(job)),
        steps.length > 1
          ? t(images ? 'containerManager.job.images' : 'containerManager.job.projects', { count: steps.length })
          : steps[0]?.label,
      )}
      <div className="cmgr-job-body">
        {running && !waiting && (
          <div className="meter cmgr-busy" role="progressbar" aria-label={t(composeJobHeading(job))}>
            <div className="meter-fill" />
          </div>
        )}
        {running && waiting && <p className="cmgr-hint">{t('packages.job.waiting')}</p>}
        {!running && job.state !== 'succeeded' && (
          <div className={`cmgr-notice ${job.state === 'failed' ? 'error' : 'warn'}`} role="status">
            <IconImage name={job.state === 'failed' ? 'dialog-error-symbolic' : 'dialog-warning-symbolic'} size={16} />
            <span className="cmgr-notice-text">
              {failed.length > 0 && job.code !== 'start_failed'
                ? t(images ? 'containerManager.job.imagePull.failedNames' : 'containerManager.job.failedNames', {
                    names: failed.join(', '),
                    count: failed.length,
                  })
                : t(reason ?? 'containerManager.job.reason.jobFailed')}
            </span>
          </div>
        )}
        {steps.length > 0 && (
          <ul className="cmgr-steps">
            {steps.map((s, i) => {
              const secs = stepSeconds(s)
              const detail = [
                t(STEP_STATES[s.state]),
                s.exitCode !== undefined ? t('containerManager.job.exitCode', { code: s.exitCode }) : null,
                secs !== null ? formatElapsed(secs, lang) : null,
              ]
                .filter(Boolean)
                .join(' · ')
              return (
                <li key={`${i}:${s.label}`} className={`cmgr-step ${s.state}`}>
                  {s.state === 'running' ? (
                    <span className="cmgr-spinner" aria-hidden="true" />
                  ) : s.state === 'pending' ? (
                    <span className="cmgr-step-dot" aria-hidden="true" />
                  ) : (
                    <IconImage name={STEP_ICONS[s.state]} size={16} />
                  )}
                  <span className="cmgr-name">{s.label}</span>
                  <span className={`cmgr-sub${s.state === 'failed' ? ' level-crit' : ''}`}>{detail}</span>
                </li>
              )
            })}
          </ul>
        )}
        <JobOutputView output={output} running={running} incomplete={job.outputIncomplete === true} />
        {running && <p className="cmgr-hint">{t('containerManager.job.background')}</p>}
      </div>
      <div className="cmgr-editor-foot cmgr-job-foot">
        <span className="cmgr-sub cmgr-status-line">{foot}</span>
        <span className="cmgr-spacer" />
        {output && output.text !== '' && (
          <CopyButton text={output.text} label={t('containerManager.job.copy')} className="addon-button" />
        )}
        {!running && firstFailed && (
          <button type="button" className="addon-button" onClick={() => onEdit(firstFailed)}>
            {t('containerManager.job.edit', { name: firstFailed.name })}
          </button>
        )}
        <button type="button" className="addon-button primary" onClick={onBack}>
          {t('containerManager.job.close')}
        </button>
      </div>
    </div>
  )
}

// JobOutputView는 작업 출력이다. 단계 머리 줄은 흐리게, 실패 표시는 오류 색으로 그린다. 맨 아래에 있으면 새 출력을
// 따라가고, 위로 올려 보는 동안은 따라가지 않는다(시스템 업데이트 창의 출력과 같다).
function JobOutputView({ output, running, incomplete }: { output: OutputBuffer | null; running: boolean; incomplete: boolean }) {
  const { t } = useTranslation()
  const ref = useRef<HTMLPreElement>(null)
  const [follow, setFollow] = useState(true)
  const text = output?.text ?? ''
  useLayoutEffect(() => {
    const el = ref.current
    if (el && follow) el.scrollTop = el.scrollHeight
  }, [text, follow])
  const onScroll = () => {
    const el = ref.current
    if (el) setFollow(el.scrollHeight - el.scrollTop - el.clientHeight < 24)
  }
  const meta: string[] = []
  if (output) meta.push(t('packages.job.lines', { count: output.lines }))
  if (output?.truncated || incomplete) meta.push(t('packages.job.truncated'))
  if (running && follow) meta.push(t('packages.job.following'))
  const lines = text.split('\n')
  return (
    <>
      <div className="cmgr-output-head">
        <span className="cmgr-output-title">{t('containerManager.job.output')}</span>
        <span className="cmgr-sub">{meta.join(' · ')}</span>
      </div>
      <pre ref={ref} className="cmgr-output selectable" tabIndex={0} onScroll={onScroll}>
        {text
          ? lines.map((line, i) => {
              const kind = lineKind(line)
              const end = i < lines.length - 1 ? '\n' : ''
              return kind === 'plain' ? (
                line + end
              ) : (
                <span key={i} className={kind === 'head' ? 'dim' : 'err'}>
                  {line + end}
                </span>
              )
            })
          : output && !running
            ? t('packages.job.noOutput')
            : ''}
      </pre>
    </>
  )
}
