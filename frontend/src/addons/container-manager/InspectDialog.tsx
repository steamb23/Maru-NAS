// 컨테이너 상세 정보 대화상자(시안 K4): docker inspect를 개요·환경 변수·라벨·원문 탭으로 보인다. 환경 변수와 원문의
// 비밀번호처럼 보이는 값은 화면에서만 가리고, 서버는 기록·캐시하지 않는다.
import type { ParseKeys } from 'i18next'
import { Fragment, type ReactNode, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ComposeContainerDetail, ComposeKeyValue } from '../../api/types.gen'
import { useLanguage } from '../../i18n'
import { IconImage } from '../../icons/IconImage'
import { CopyButton } from '../../shell/CopyButton'
import { Modal } from '../../shell/Modal'
import { formatDateTime } from '../common/format'
import { inspectContainer } from './api'
import { isSecretName } from './containers'
import { maskSecrets, portLabel } from './projects'
import { useLoad } from './useProjects'

type Tab = 'overview' | 'env' | 'labels' | 'raw'

const TABS: readonly Tab[] = ['overview', 'env', 'labels', 'raw']

const TAB_LABELS: Record<Tab, ParseKeys> = {
  overview: 'containerManager.inspect.tabs.overview',
  env: 'containerManager.inspect.tabs.env',
  labels: 'containerManager.inspect.tabs.labels',
  raw: 'containerManager.inspect.tabs.raw',
}

interface Props {
  // name은 상세 정보를 볼 컨테이너다. null이면 닫혀 있다.
  name: string | null
  onClose: () => void
}

export function InspectDialog({ name, onClose }: Props) {
  const { t } = useTranslation()
  // 닫는 애니메이션 동안 마지막 컨테이너를 그린다.
  const [last, setLast] = useState<string | null>(name)
  if (name && name !== last) setLast(name)
  const shown = name ?? last
  return (
    <Modal
      open={name !== null}
      onCancel={onClose}
      title={shown ? t('containerManager.inspect.title', { name: shown }) : ''}
      size={{ width: 760, height: 560 }}
      className="cmgr-output-dialog"
      onClosed={() => setLast(null)}
      footer={
        <button type="button" className="addon-button primary" onClick={onClose}>
          {t('containerManager.output.close')}
        </button>
      }
    >
      {shown && <InspectBody key={shown} name={shown} />}
    </Modal>
  )
}

function InspectBody({ name }: { name: string }) {
  const { t } = useTranslation()
  const load = useLoad(`inspect:${name}`, (signal) => inspectContainer(name, signal))
  const [tab, setTab] = useState<Tab>('overview')
  const [reveal, setReveal] = useState(false)
  const st = load.state

  if (st.status === 'loading') {
    return (
      <div className="cmgr-empty" role="status">
        <span className="cmgr-spinner" aria-hidden="true" />
        <p className="cmgr-empty-body">{t('containerManager.inspect.loading')}</p>
      </div>
    )
  }
  if (st.status === 'error') {
    return (
      <div className="cmgr-empty">
        <IconImage name="dialog-error-symbolic" size={32} />
        <p className="cmgr-empty-title">{t('containerManager.inspect.failed')}</p>
        <button type="button" className="addon-button" onClick={load.reload}>
          {t('containerManager.inspect.reload')}
        </button>
      </div>
    )
  }
  const d = st.data
  // 표로 읽지 못했으면 원문 탭만 쓴다.
  const current: Tab = d.parsed ? tab : 'raw'
  const secretEnv = d.env.some((kv) => isSecretName(kv.name))
  const rawPieces = current === 'raw' ? maskSecrets(d.raw.replace(/\n+$/, '')) : []
  const rawSecret = rawPieces.some((p) => p.secret)
  const canReveal = (current === 'env' && secretEnv) || (current === 'raw' && rawSecret)

  return (
    <div className="cmgr-output-body">
      {!d.parsed && (
        <div className="cmgr-notice" role="status">
          <IconImage name="dialog-information-symbolic" size={16} />
          <span className="cmgr-notice-text">{t('containerManager.inspect.notParsed')}</span>
        </div>
      )}
      {d.parsed && (
        <div className="cmgr-filetabs-row">
          <div className="cmgr-filetabs" role="tablist">
            {TABS.map((x) => (
              <button
                key={x}
                type="button"
                role="tab"
                className="cmgr-filetab"
                aria-selected={current === x}
                onClick={() => setTab(x)}
              >
                {t(TAB_LABELS[x])}
              </button>
            ))}
          </div>
        </div>
      )}
      {current !== 'overview' && (
        <div className="cmgr-output-head">
          <span className="cmgr-sub">{canReveal ? t('containerManager.inspect.maskHint') : ''}</span>
          <span className="cmgr-spacer" />
          {canReveal && (
            <button type="button" className="addon-button cmgr-small" aria-pressed={reveal} onClick={() => setReveal((v) => !v)}>
              <IconImage name={reveal ? 'view-conceal-symbolic' : 'view-reveal-symbolic'} size={14} />
              {t(reveal ? 'containerManager.output.hide' : 'containerManager.output.reveal')}
            </button>
          )}
          <button type="button" className="addon-button cmgr-small" onClick={load.reload}>
            <IconImage name="view-refresh-symbolic" size={14} />
            {t('containerManager.inspect.reload')}
          </button>
          <CopyButton
            text={current === 'raw' ? d.raw : keyValueText(current === 'env' ? d.env : d.labels)}
            label={t('containerManager.output.copy')}
            className="addon-button cmgr-small"
          />
        </div>
      )}
      <div className="cmgr-inspect-pane">
        {current === 'overview' && <Overview d={d} />}
        {current === 'env' && <KeyValueTable list={d.env} reveal={reveal} mask />}
        {current === 'labels' && <KeyValueTable list={d.labels} reveal />}
        {current === 'raw' && (
          <pre className="cmgr-output selectable" tabIndex={0}>
            {rawPieces.map((p, i) =>
              p.secret && !reveal ? (
                <span key={i} className="cmgr-secret" role="img" aria-label={t('containerManager.output.masked')}>
                  ••••••
                </span>
              ) : (
                <Fragment key={i}>{p.text}</Fragment>
              ),
            )}
          </pre>
        )}
      </div>
    </div>
  )
}

// keyValueText는 복사할 때의 KEY=값 줄이다(가린 값도 원문으로 복사한다. 복사 단추는 사용자가 누를 때만 쓴다).
function keyValueText(list: readonly ComposeKeyValue[]): string {
  return list.map((kv) => `${kv.name}=${kv.value}`).join('\n')
}

function Overview({ d }: { d: ComposeContainerDetail }) {
  const { t } = useTranslation()
  const lang = useLanguage()
  const none = <span className="cmgr-sub">{t('containerManager.inspect.none')}</span>
  const time = (iso: string | undefined) => (iso ? formatDateTime(iso, lang) : none)
  const rows: { label: ParseKeys; value: ReactNode }[] = [
    { label: 'containerManager.inspect.fields.image', value: <span className="cmgr-mono selectable">{d.image}</span> },
    { label: 'containerManager.inspect.fields.state', value: d.state },
    ...(d.health ? [{ label: 'containerManager.inspect.fields.health' as const, value: d.health }] : []),
    { label: 'containerManager.inspect.fields.created', value: time(d.created) },
    { label: 'containerManager.inspect.fields.started', value: time(d.startedAt) },
    { label: 'containerManager.inspect.fields.finished', value: time(d.finishedAt) },
    { label: 'containerManager.inspect.fields.exitCode', value: String(d.exitCode) },
    { label: 'containerManager.inspect.fields.restartPolicy', value: <span className="cmgr-mono">{d.restartPolicy}</span> },
    { label: 'containerManager.inspect.fields.restartCount', value: String(d.restartCount) },
    {
      label: 'containerManager.inspect.fields.command',
      value: d.command ? <span className="cmgr-mono selectable">{d.command}</span> : none,
    },
    {
      label: 'containerManager.inspect.fields.ports',
      value:
        d.ports.length > 0 ? (
          <span className="cmgr-states">
            {d.ports.map((p) => (
              <span key={`${p.published}/${p.target}/${p.protocol}`} className="cmgr-mono">
                {portLabel(p)}
                {p.addresses.length > 0 && <span className="cmgr-sub"> [{p.addresses.join(', ')}]</span>}
              </span>
            ))}
          </span>
        ) : (
          none
        ),
    },
    {
      label: 'containerManager.inspect.fields.mounts',
      value:
        d.mounts.length > 0 ? (
          <span className="cmgr-states">
            {d.mounts.map((m) => (
              <span key={m.destination} className="cmgr-mono selectable">
                {m.name || m.source} → {m.destination}
                <span className="cmgr-sub">
                  {' '}
                  ({m.type}
                  {m.readOnly ? `, ${t('containerManager.inspect.readOnly')}` : ''})
                </span>
              </span>
            ))}
          </span>
        ) : (
          none
        ),
    },
    {
      label: 'containerManager.inspect.fields.networks',
      value:
        d.networks.length > 0 ? (
          <span className="cmgr-states">
            {d.networks.map((n) => (
              <span key={n.name} className="cmgr-mono selectable">
                {n.name}
                {(n.ipAddress || n.ipv6Address) && (
                  <span className="cmgr-sub"> {[n.ipAddress, n.ipv6Address].filter(Boolean).join(', ')}</span>
                )}
              </span>
            ))}
          </span>
        ) : (
          none
        ),
    },
    { label: 'containerManager.inspect.fields.id', value: <span className="cmgr-mono selectable cmgr-break">{d.id}</span> },
    { label: 'containerManager.inspect.fields.imageId', value: <span className="cmgr-mono selectable cmgr-break">{d.imageId}</span> },
  ]
  return (
    <dl className="cmgr-inspect-list">
      {rows.map((row) => (
        <Fragment key={row.label}>
          <dt>{t(row.label)}</dt>
          <dd>{row.value}</dd>
        </Fragment>
      ))}
    </dl>
  )
}

function KeyValueTable({ list, reveal, mask = false }: { list: readonly ComposeKeyValue[]; reveal: boolean; mask?: boolean }) {
  const { t } = useTranslation()
  if (list.length === 0) return <p className="cmgr-hint">{t('containerManager.inspect.none')}</p>
  return (
    <table className="cmgr-table cmgr-kv">
      <tbody>
        {list.map((kv, i) => (
          <tr key={`${kv.name}\0${i}`}>
            <td className="cmgr-mono selectable cmgr-break">{kv.name}</td>
            <td className="cmgr-mono cmgr-break">
              {mask && !reveal && isSecretName(kv.name) && kv.value !== '' ? (
                <span className="cmgr-secret" role="img" aria-label={t('containerManager.output.masked')}>
                  ••••••
                </span>
              ) : (
                <span className="selectable">{kv.value}</span>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
