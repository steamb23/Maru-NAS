// 이미지 상세 정보 대화상자(시안 I3): docker image inspect를 개요·환경 변수·라벨·원문 탭으로 보인다(컨테이너 상세 정보와
// 같은 문법). 환경 변수와 원문의 비밀번호처럼 보이는 값은 화면에서만 가린다.
import type { ParseKeys } from 'i18next'
import { Fragment, type ReactNode, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ComposeImage, ComposeImageDetail, ComposeKeyValue } from '../../api/types.gen'
import { useLanguage } from '../../i18n'
import { IconImage } from '../../icons/IconImage'
import { CopyButton } from '../../shell/CopyButton'
import { Modal } from '../../shell/Modal'
import { formatBytes, formatDateTime } from '../common/format'
import { isSecretName } from './containers'
import { UPDATE_LABELS, imageLabel } from './images'
import { inspectImage } from './imagesApi'
import { maskSecrets } from './projects'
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
  // image는 상세 정보를 볼 이미지다. null이면 닫혀 있다.
  image: ComposeImage | null
  // canPull이면 바닥 줄에 받기 단추를 보인다(서버 작업이 없고 받을 참조가 있을 때).
  canPull: boolean
  onPull: (im: ComposeImage) => void
  onClose: () => void
}

// inspectTarget은 상세 정보의 대상이다(태그가 있으면 저장소:태그, 없으면 첫 이미지 id).
function inspectTarget(im: ComposeImage): string {
  return im.ref || im.ids[0] || ''
}

export function ImageInspectDialog({ image, canPull, onPull, onClose }: Props) {
  const { t } = useTranslation()
  // 닫는 애니메이션 동안 마지막 이미지를 그린다.
  const [last, setLast] = useState<ComposeImage | null>(image)
  if (image && image !== last) setLast(image)
  const shown = image ?? last
  return (
    <Modal
      open={image !== null}
      onCancel={onClose}
      title={shown ? t('containerManager.inspect.title', { name: imageLabel(shown) }) : ''}
      size={{ width: 760, height: 560 }}
      className="cmgr-output-dialog"
      onClosed={() => setLast(null)}
      footer={
        <>
          {shown?.pullRef && (
            <button type="button" className="addon-button" disabled={!canPull} onClick={() => shown && onPull(shown)}>
              {t('containerManager.images.pull')}
            </button>
          )}
          <button type="button" className="addon-button primary" onClick={onClose}>
            {t('containerManager.output.close')}
          </button>
        </>
      }
    >
      {shown && <InspectBody key={inspectTarget(shown)} image={shown} />}
    </Modal>
  )
}

function InspectBody({ image }: { image: ComposeImage }) {
  const { t } = useTranslation()
  const target = inspectTarget(image)
  // 상세 정보는 목록을 바꾸지 않으므로 다시 받기도 목록을 건드리지 않는다.
  const load = useLoad(`image-inspect:${target}`, (signal) => inspectImage(target, signal))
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
        {current === 'overview' && <Overview d={d} image={image} />}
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

function keyValueText(list: readonly ComposeKeyValue[]): string {
  return list.map((kv) => `${kv.name}=${kv.value}`).join('\n')
}

function Overview({ d, image }: { d: ComposeImageDetail; image: ComposeImage }) {
  const { t } = useTranslation()
  const lang = useLanguage()
  const none = <span className="cmgr-sub">{t('containerManager.inspect.none')}</span>
  const list = (items: readonly string[]) =>
    items.length > 0 ? (
      <span className="cmgr-states">
        {items.map((x) => (
          <span key={x} className="cmgr-mono selectable cmgr-break">
            {x}
          </span>
        ))}
      </span>
    ) : (
      none
    )
  const run = [d.entrypoint, d.command].filter(Boolean).join(' ')
  const rows: { label: ParseKeys; value: ReactNode }[] = [
    { label: 'containerManager.images.fields.tags', value: list(d.repoTags) },
    { label: 'containerManager.images.fields.digests', value: list(d.repoDigests) },
    { label: 'containerManager.images.fields.id', value: <span className="cmgr-mono selectable cmgr-break">{d.id}</span> },
    { label: 'containerManager.images.fields.created', value: d.created ? formatDateTime(d.created, lang) : none },
    { label: 'containerManager.images.fields.platform', value: d.platform ? <span className="cmgr-mono">{d.platform}</span> : none },
    {
      label: 'containerManager.images.fields.size',
      value: t('containerManager.images.sizeLayers', { size: formatBytes(d.size, lang), count: d.layers }),
    },
    { label: 'containerManager.images.fields.command', value: run ? <span className="cmgr-mono selectable">{run}</span> : none },
    { label: 'containerManager.images.fields.workingDir', value: d.workingDir ? <span className="cmgr-mono">{d.workingDir}</span> : none },
    { label: 'containerManager.images.fields.user', value: d.user ? <span className="cmgr-mono">{d.user}</span> : none },
    { label: 'containerManager.images.fields.ports', value: list(d.ports) },
    { label: 'containerManager.images.fields.volumes', value: list(d.volumes) },
    {
      label: 'containerManager.images.fields.usage',
      value: image.inUse
        ? image.projects.length > 0
          ? image.projects.join(', ')
          : t('containerManager.images.usage.outside')
        : t('containerManager.images.usage.unused'),
    },
    { label: 'containerManager.images.fields.update', value: t(UPDATE_LABELS[image.update]) },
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
