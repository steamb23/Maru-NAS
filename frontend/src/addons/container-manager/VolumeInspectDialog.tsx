// 볼륨 상세 정보 대화상자(시안 V2, 컨테이너 상세 정보와 같은 문법): docker volume inspect를 개요·옵션·라벨·원문 탭으로
// 보인다. 옵션과 원문의 비밀번호(password=)는 서버가 가려서 보내므로 화면에서 드러낼 수 없다.
import type { ParseKeys } from 'i18next'
import { Fragment, type ReactNode, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ComposeKeyValue, ComposeVolume, ComposeVolumeDetail } from '../../api/types.gen'
import { useLanguage } from '../../i18n'
import { IconImage } from '../../icons/IconImage'
import { CopyButton } from '../../shell/CopyButton'
import { Modal } from '../../shell/Modal'
import { formatBytes, formatDateTime } from '../common/format'
import { useLoad } from './useProjects'
import { shortName } from './volumes'
import { inspectVolume } from './volumesApi'

type Tab = 'overview' | 'options' | 'labels' | 'raw'

const TABS: readonly Tab[] = ['overview', 'options', 'labels', 'raw']

const TAB_LABELS: Record<Tab, ParseKeys> = {
  overview: 'containerManager.volumes.inspect.tabs.overview',
  options: 'containerManager.volumes.inspect.tabs.options',
  labels: 'containerManager.volumes.inspect.tabs.labels',
  raw: 'containerManager.volumes.inspect.tabs.raw',
}

interface Props {
  // name은 상세 정보를 볼 볼륨이다. null이면 닫혀 있다.
  name: string | null
  // volume은 목록의 그 볼륨이다(크기와 쓰는 컨테이너는 목록 값을 보인다). 목록에서 사라졌으면 null이다.
  volume: ComposeVolume | null
  onClose: () => void
}

export function VolumeInspectDialog({ name, volume, onClose }: Props) {
  const { t } = useTranslation()
  // 닫는 애니메이션 동안 마지막 볼륨을 그린다.
  const [last, setLast] = useState<string | null>(name)
  if (name && name !== last) setLast(name)
  const shown = name ?? last
  const title = shown ? (volume?.name === shown ? shortName(volume) : shown) : ''
  return (
    <Modal
      open={name !== null}
      onCancel={onClose}
      title={shown ? t('containerManager.inspect.title', { name: title }) : ''}
      size={{ width: 720, height: 520 }}
      className="cmgr-output-dialog"
      onClosed={() => setLast(null)}
      footer={
        <button type="button" className="addon-button primary" onClick={onClose}>
          {t('containerManager.output.close')}
        </button>
      }
    >
      {shown && <InspectBody key={shown} name={shown} volume={volume?.name === shown ? volume : null} />}
    </Modal>
  )
}

function InspectBody({ name, volume }: { name: string; volume: ComposeVolume | null }) {
  const { t } = useTranslation()
  const load = useLoad(`volume-inspect:${name}`, (signal) => inspectVolume(name, signal))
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
            text={current === 'raw' ? d.raw : keyValueText(current === 'options' ? d.options : d.labels)}
            label={t('containerManager.output.copy')}
            className="addon-button cmgr-small"
          />
        </div>
      )}
      <div className="cmgr-inspect-pane">
        {current === 'overview' && <Overview d={d} volume={volume} />}
        {current === 'options' && <KeyValueTable list={d.options} />}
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

// keyValueText는 복사할 때의 이름=값 줄이다(서버가 가린 비밀번호는 가린 그대로 복사된다).
function keyValueText(list: readonly ComposeKeyValue[]): string {
  return list.map((kv) => `${kv.name}=${kv.value}`).join('\n')
}

function Overview({ d, volume }: { d: ComposeVolumeDetail; volume: ComposeVolume | null }) {
  const { t } = useTranslation()
  const lang = useLanguage()
  const none = <span className="cmgr-sub">{t('containerManager.inspect.none')}</span>
  const rows: { label: ParseKeys; value: ReactNode }[] = [
    { label: 'containerManager.volumes.inspect.fields.name', value: <span className="cmgr-mono selectable cmgr-break">{d.name}</span> },
    { label: 'containerManager.volumes.inspect.fields.driver', value: <span className="cmgr-mono">{d.driver}</span> },
    { label: 'containerManager.volumes.inspect.fields.scope', value: d.scope || none },
    {
      label: 'containerManager.volumes.inspect.fields.mountpoint',
      value: d.mountpoint ? <span className="cmgr-mono selectable cmgr-break">{d.mountpoint}</span> : none,
    },
    { label: 'containerManager.volumes.inspect.fields.created', value: d.created ? formatDateTime(d.created, lang) : none },
    {
      label: 'containerManager.volumes.inspect.fields.size',
      value:
        volume?.size !== undefined ? (
          formatBytes(volume.size, lang)
        ) : (
          <span className="cmgr-sub">{t('containerManager.volumes.inspect.sizeUnknown')}</span>
        ),
    },
    {
      label: 'containerManager.volumes.inspect.fields.containers',
      value:
        volume && volume.containers.length > 0 ? (
          <span className="cmgr-states">
            {volume.containers.map((c) => (
              <span key={c} className="cmgr-mono selectable">
                {c}
              </span>
            ))}
          </span>
        ) : (
          none
        ),
    },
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
