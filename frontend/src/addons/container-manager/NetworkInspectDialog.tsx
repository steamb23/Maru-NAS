// 네트워크 상세 정보 대화상자: docker network inspect를 개요·라벨·원문 탭으로 보인다(컨테이너 상세 정보와 같은 틀).
import type { ParseKeys } from 'i18next'
import { Fragment, type ReactNode, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ComposeKeyValue, ComposeNetworkDetail } from '../../api/types.gen'
import { useLanguage } from '../../i18n'
import { IconImage } from '../../icons/IconImage'
import { CopyButton } from '../../shell/CopyButton'
import { Modal } from '../../shell/Modal'
import { formatDateTime } from '../common/format'
import { inspectNetwork } from './networksApi'
import { useLoad } from './useProjects'

type Tab = 'overview' | 'labels' | 'raw'

const TABS: readonly Tab[] = ['overview', 'labels', 'raw']

const TAB_LABELS: Record<Tab, ParseKeys> = {
  overview: 'containerManager.inspect.tabs.overview',
  labels: 'containerManager.inspect.tabs.labels',
  raw: 'containerManager.inspect.tabs.raw',
}

interface Props {
  // name은 상세 정보를 볼 네트워크다. null이면 닫혀 있다.
  name: string | null
  onClose: () => void
}

export function NetworkInspectDialog({ name, onClose }: Props) {
  const { t } = useTranslation()
  // 닫는 애니메이션 동안 마지막 네트워크를 그린다.
  const [last, setLast] = useState<string | null>(name)
  if (name && name !== last) setLast(name)
  const shown = name ?? last
  return (
    <Modal
      open={name !== null}
      onCancel={onClose}
      title={shown ? t('containerManager.inspect.title', { name: shown }) : ''}
      size={{ width: 720, height: 540 }}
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
  const load = useLoad(`network-inspect:${name}`, (signal) => inspectNetwork(name, signal))
  const [tab, setTab] = useState<Tab>('overview')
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
          <span className="cmgr-spacer" />
          <button type="button" className="addon-button cmgr-small" onClick={load.reload}>
            <IconImage name="view-refresh-symbolic" size={14} />
            {t('containerManager.inspect.reload')}
          </button>
          <CopyButton
            text={current === 'raw' ? d.raw : keyValueText(d.labels)}
            label={t('containerManager.output.copy')}
            className="addon-button cmgr-small"
          />
        </div>
      )}
      <div className="cmgr-inspect-pane">
        {current === 'overview' && <Overview d={d} />}
        {current === 'labels' && <KeyValueTable list={d.labels} />}
        {current === 'raw' && (
          <pre className="cmgr-output selectable" tabIndex={0}>
            {d.raw.replace(/\n+$/, '')}
          </pre>
        )}
      </div>
    </div>
  )
}

function keyValueText(list: readonly ComposeKeyValue[]): string {
  return list.map((kv) => `${kv.name}=${kv.value}`).join('\n')
}

function Overview({ d }: { d: ComposeNetworkDetail }) {
  const { t } = useTranslation()
  const lang = useLanguage()
  const none = <span className="cmgr-sub">{t('containerManager.inspect.none')}</span>
  const yesNo = (v: boolean) => t(v ? 'containerManager.networks.detail.yes' : 'containerManager.networks.detail.no')
  const mono = (s: string) => <span className="cmgr-mono selectable">{s}</span>
  const rows: { label: ParseKeys; value: ReactNode }[] = [
    { label: 'containerManager.networks.detail.driver', value: d.driver ? mono(d.driver) : none },
    { label: 'containerManager.networks.detail.scope', value: d.scope ? mono(d.scope) : none },
    { label: 'containerManager.networks.detail.created', value: d.created ? formatDateTime(d.created, lang) : none },
    { label: 'containerManager.networks.detail.internal', value: yesNo(d.internal) },
    { label: 'containerManager.networks.detail.ipv6', value: yesNo(d.ipv6) },
    {
      label: 'containerManager.networks.detail.ipam',
      value:
        d.ipam.length > 0 ? (
          <span className="cmgr-states">
            {d.ipam.map((c, i) => (
              <span key={`${c.subnet}\0${i}`} className="cmgr-net-ipam">
                <span className="cmgr-mono selectable">{c.subnet || '—'}</span>
                {c.gateway && (
                  <span className="cmgr-sub">
                    {t('containerManager.networks.detail.gateway')} <span className="cmgr-mono selectable">{c.gateway}</span>
                  </span>
                )}
                {c.ipRange && (
                  <span className="cmgr-sub">
                    {t('containerManager.networks.detail.ipRange')} <span className="cmgr-mono selectable">{c.ipRange}</span>
                  </span>
                )}
                {c.auxAddresses.length > 0 && (
                  <span className="cmgr-sub">
                    {t('containerManager.networks.detail.aux')}{' '}
                    <span className="cmgr-mono selectable">{c.auxAddresses.map((kv) => `${kv.name}=${kv.value}`).join(', ')}</span>
                  </span>
                )}
              </span>
            ))}
          </span>
        ) : (
          none
        ),
    },
    {
      label: 'containerManager.networks.detail.options',
      value:
        d.options.length > 0 ? (
          <span className="cmgr-states">
            {d.options.map((kv) => (
              <span key={kv.name} className="cmgr-mono selectable cmgr-break">
                {kv.name}={kv.value}
              </span>
            ))}
          </span>
        ) : (
          none
        ),
    },
    {
      label: 'containerManager.networks.detail.endpoints',
      value:
        d.endpoints.length > 0 ? (
          <span className="cmgr-states">
            {d.endpoints.map((e) => (
              <span key={e.name} className="cmgr-mono selectable">
                {e.name}
                {(e.ipv4Address || e.ipv6Address) && (
                  <span className="cmgr-sub"> {[e.ipv4Address, e.ipv6Address].filter(Boolean).join(', ')}</span>
                )}
              </span>
            ))}
          </span>
        ) : (
          none
        ),
    },
    { label: 'containerManager.networks.detail.id', value: <span className="cmgr-mono selectable cmgr-break">{d.id}</span> },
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

function KeyValueTable({ list }: { list: readonly ComposeKeyValue[] }) {
  const { t } = useTranslation()
  if (list.length === 0) return <p className="cmgr-hint">{t('containerManager.inspect.none')}</p>
  return (
    <table className="cmgr-table cmgr-kv">
      <tbody>
        {list.map((kv, i) => (
          <tr key={`${kv.name}\0${i}`}>
            <td className="cmgr-mono selectable cmgr-break">{kv.name}</td>
            <td className="cmgr-mono selectable cmgr-break">{kv.value}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
