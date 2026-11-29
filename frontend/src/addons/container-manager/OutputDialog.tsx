// 바로 결과를 읽는 조작의 대화상자: 파일 검사(docker compose config), 컨테이너 목록(ps), 로그(logs), 컨테이너 하나의
// 로그(docker logs). 로그는 컨테이너 머리나 시각을 흐리게, 비밀번호처럼 보이는 값을 가려 보인다(화면에서만 가린다).
import type { ParseKeys } from 'i18next'
import { Fragment, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { IconImage } from '../../icons/IconImage'
import { CopyButton } from '../../shell/CopyButton'
import { Modal } from '../../shell/Modal'
import { type OutputKind, runOutput } from './api'
import { splitTimestamp } from './containers'
import { type LogPiece, logPieces } from './projects'
import { useLoad } from './useProjects'

export interface OutputRequest {
  kind: OutputKind
  // uuid는 조작의 대상이다(프로젝트 uuid, container-logs는 컨테이너 이름).
  uuid: string
  name: string
}

const TITLES: Record<OutputKind, ParseKeys> = {
  check: 'containerManager.output.check.title',
  ps: 'containerManager.output.ps.title',
  logs: 'containerManager.output.logs.title',
  'container-logs': 'containerManager.output.containerLogs.title',
}

interface Props {
  request: OutputRequest | null
  onClose: () => void
}

export function OutputDialog({ request, onClose }: Props) {
  const { t } = useTranslation()
  // 닫는 애니메이션 동안 마지막 요청을 그린다.
  const [last, setLast] = useState<OutputRequest | null>(request)
  if (request && request !== last) setLast(request)
  const shown = request ?? last
  return (
    <Modal
      open={request !== null}
      onCancel={onClose}
      title={shown ? t(TITLES[shown.kind], { name: shown.name }) : ''}
      size={{ width: 760, height: shown?.kind === 'check' ? undefined : 560 }}
      className="cmgr-output-dialog"
      onClosed={() => setLast(null)}
      footer={
        <button type="button" className="addon-button primary" onClick={onClose}>
          {t('containerManager.output.close')}
        </button>
      }
    >
      {shown && <OutputBody key={`${shown.kind}:${shown.uuid}`} request={shown} />}
    </Modal>
  )
}

function OutputBody({ request }: { request: OutputRequest }) {
  const { t } = useTranslation()
  const load = useLoad(`${request.kind}:${request.uuid}`, (signal) => runOutput(request.kind, request.uuid, signal))
  const [reveal, setReveal] = useState(false)
  const st = load.state

  if (st.status === 'loading') {
    return (
      <div className="cmgr-empty" role="status">
        <span className="cmgr-spinner" aria-hidden="true" />
        <p className="cmgr-empty-body">{t('containerManager.output.loading')}</p>
      </div>
    )
  }
  if (st.status === 'error') {
    return (
      <div className="cmgr-empty">
        <IconImage name="dialog-error-symbolic" size={32} />
        <p className="cmgr-empty-title">{t('containerManager.output.failed')}</p>
        <button type="button" className="addon-button" onClick={load.reload}>
          {t('containerManager.editor.retry')}
        </button>
      </div>
    )
  }
  const out = st.data
  const text = out.output.replace(/\n+$/, '')
  const logs = request.kind === 'logs' || request.kind === 'container-logs'
  const pieces = logs ? logPieces(text, request.kind === 'container-logs' ? splitTimestamp : undefined) : null
  const hasSecret = pieces?.some((p) => p.kind === 'secret') ?? false

  return (
    <div className="cmgr-output-body">
      {request.kind === 'check' &&
        (out.ok ? (
          <div className="cmgr-notice ok" role="status">
            <IconImage name="process-completed-symbolic" size={16} />
            <span className="cmgr-notice-text">{t('containerManager.output.check.ok')}</span>
          </div>
        ) : (
          <div className="cmgr-notice error" role="status">
            <IconImage name="dialog-error-symbolic" size={16} />
            <span className="cmgr-notice-text">{t('containerManager.output.check.failed')}</span>
          </div>
        ))}
      {request.kind !== 'check' && !out.ok && (
        <div className="cmgr-notice error" role="status">
          <IconImage name="dialog-error-symbolic" size={16} />
          <span className="cmgr-notice-text">
            {out.exitCode !== undefined
              ? t('containerManager.output.exitCode', { code: out.exitCode })
              : t('containerManager.output.failed')}
          </span>
        </div>
      )}
      <div className="cmgr-output-head">
        <span className="cmgr-sub">
          {logs
            ? t(request.kind === 'container-logs' ? 'containerManager.output.containerLogs.hint' : 'containerManager.output.logs.hint')
            : ''}
          {out.truncated ? `${logs ? ' · ' : ''}${t('containerManager.output.truncated')}` : ''}
        </span>
        <span className="cmgr-spacer" />
        {hasSecret && (
          <button type="button" className="addon-button cmgr-small" aria-pressed={reveal} onClick={() => setReveal((v) => !v)}>
            <IconImage name={reveal ? 'view-conceal-symbolic' : 'view-reveal-symbolic'} size={14} />
            {t(reveal ? 'containerManager.output.hide' : 'containerManager.output.reveal')}
          </button>
        )}
        {request.kind !== 'check' && (
          <button type="button" className="addon-button cmgr-small" onClick={load.reload}>
            <IconImage name="view-refresh-symbolic" size={14} />
            {t('containerManager.output.refresh')}
          </button>
        )}
        {text !== '' && <CopyButton text={text} label={t('containerManager.output.copy')} className="addon-button cmgr-small" />}
      </div>
      {text === '' ? (
        request.kind !== 'check' && <p className="cmgr-hint">{t('containerManager.output.empty')}</p>
      ) : (
        <pre className="cmgr-output selectable" tabIndex={0}>
          {pieces ? <LogText pieces={pieces} reveal={reveal} /> : text}
        </pre>
      )}
    </div>
  )
}

// LogText는 로그를 그린다. 컨테이너 머리("이름 | ")는 흐리게, 가릴 값은 reveal이 아니면 점으로 보인다.
function LogText({ pieces, reveal }: { pieces: readonly LogPiece[]; reveal: boolean }) {
  const { t } = useTranslation()
  return (
    <>
      {pieces.map((p, i) => {
        if (p.kind === 'prefix')
          return (
            <span key={i} className="dim">
              {p.text}
            </span>
          )
        if (p.kind === 'secret')
          return reveal ? (
            <span key={i} className="cmgr-secret shown">
              {p.text}
            </span>
          ) : (
            <span key={i} className="cmgr-secret" role="img" aria-label={t('containerManager.output.masked')}>
              ••••••
            </span>
          )
        return <Fragment key={i}>{p.text}</Fragment>
      })}
    </>
  )
}
