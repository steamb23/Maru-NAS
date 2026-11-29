// 컨테이너 연결 대화상자: 네트워크에 연결할 컨테이너(이미 연결된 것은 빼고, host·none 네트워크를 쓰는 것은 고를 수 없음)와
// 고정 IPv4 주소(선택, 서브넷이 있는 사용자 네트워크만)를 받는다. docker가 거절하면 그 출력을 대화상자 안에 보인다.
import type { ParseKeys } from 'i18next'
import { type FormEvent, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ComposeNetwork, ComposeNetworkContainer } from '../../api/types.gen'
import { IconImage } from '../../icons/IconImage'
import { Modal } from '../../shell/Modal'
import { rejectedDetail } from './api'
import { checkConnectIP, ipv4Subnets, networkErrorKey } from './networks'
import { connectNetwork } from './networksApi'

interface Props {
  // network는 연결할 네트워크다. null이면 닫혀 있다.
  network: ComposeNetwork | null
  containers: readonly ComposeNetworkContainer[]
  onCancel: () => void
  onDone: (network: string) => void
}

// 다른 네트워크에 붙일 수 없는 네트워크 방식(호스트 네트워크를 쓰거나 네트워크가 없는 컨테이너).
const SOLO_NETWORKS = ['host', 'none']

const soloNetworks = (c: ComposeNetworkContainer) => c.networks.filter((n) => SOLO_NETWORKS.includes(n))

export function NetworkConnectDialog({ network, containers, onCancel, onDone }: Props) {
  const { t } = useTranslation()
  const id = useId()
  const selectRef = useRef<HTMLSelectElement>(null)
  // 닫는 애니메이션 동안 마지막 네트워크를 그린다.
  const [last, setLast] = useState<ComposeNetwork | null>(network)
  if (network && network !== last) setLast(network)
  const shown = network ?? last
  const [container, setContainer] = useState('')
  const [ip, setIP] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<{ message: ParseKeys; detail?: string } | null>(null)
  // 다른 네트워크로 열면 비운다.
  const [openedFor, setOpenedFor] = useState<string | null>(null)
  if ((network?.name ?? null) !== openedFor) {
    setOpenedFor(network?.name ?? null)
    if (network) {
      setContainer('')
      setIP('')
      setBusy(false)
      setFailure(null)
    }
  }

  const members = new Set(shown?.members.map((m) => m.name))
  const candidates = containers.filter((c) => !members.has(c.name))
  // 고정 IP는 서브넷을 직접 정한 사용자 네트워크에서만 docker가 받는다.
  const subnets = !shown || shown.builtin ? [] : ipv4Subnets(shown)
  const ipError = checkConnectIP(ip, subnets)
  const picked = candidates.find((c) => c.name === container)
  const ok = shown !== null && picked !== undefined && soloNetworks(picked).length === 0 && ipError === null && !busy

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!ok || !shown) return
    setBusy(true)
    setFailure(null)
    try {
      await connectNetwork(shown.name, container, ip.trim())
      onDone(shown.name)
    } catch (err) {
      setFailure({ message: networkErrorKey(err), detail: rejectedDetail(err) })
    }
    setBusy(false)
  }

  return (
    <Modal
      open={network !== null}
      onCancel={busy ? undefined : onCancel}
      title={shown ? t('containerManager.networks.connectDialog.title', { name: shown.name }) : ''}
      size={{ width: 440 }}
      className="cmgr-net-connect"
      initialFocus={selectRef}
      onClosed={() => setLast(null)}
      footer={
        <>
          <button type="button" className="addon-button" disabled={busy} onClick={onCancel}>
            {t('dialog.cancel')}
          </button>
          <button type="submit" form={`${id}-form`} className="addon-button primary" disabled={!ok}>
            {busy && <span className="cmgr-spinner" aria-hidden="true" />}
            {t(busy ? 'containerManager.networks.connectDialog.connecting' : 'containerManager.networks.connectDialog.submit')}
          </button>
        </>
      }
    >
      {shown && (
        <form id={`${id}-form`} className="cmgr-form cmgr-net-form" onSubmit={(e) => void submit(e)}>
          {candidates.length === 0 ? (
            <p className="cmgr-sub">{t('containerManager.networks.connectDialog.none')}</p>
          ) : (
            <label className="cmgr-field">
              {t('containerManager.networks.connectDialog.container')}
              <select
                ref={selectRef}
                className="cmgr-input"
                value={container}
                disabled={busy}
                onChange={(e) => setContainer(e.target.value)}
              >
                <option value="" disabled>
                  {t('containerManager.networks.connectDialog.choose')}
                </option>
                {candidates.map((c) => {
                  const solo = soloNetworks(c)
                  return (
                    <option key={c.name} value={c.name} disabled={solo.length > 0}>
                      {solo.length > 0 ? `${c.name} (${solo.join(', ')})` : c.name}
                    </option>
                  )
                })}
              </select>
            </label>
          )}
          <div className="cmgr-net-field">
            <label className="cmgr-field">
              {t('containerManager.networks.connectDialog.ip')}
              <input
                className="cmgr-input cmgr-mono"
                value={ip}
                autoComplete="off"
                spellCheck={false}
                maxLength={64}
                disabled={busy || subnets.length === 0}
                aria-invalid={ipError !== null}
                aria-describedby={ipError ? `${id}-ip-error` : undefined}
                onChange={(e) => setIP(e.target.value)}
              />
            </label>
            {ipError && (
              <p id={`${id}-ip-error`} className="cmgr-field-error">
                {t(`containerManager.networks.connectDialog.errors.${ipError}`, { subnets: subnets.join(', ') })}
              </p>
            )}
          </div>
          {failure && (
            <div className="cmgr-net-failed">
              <div className="cmgr-notice error" role="alert">
                <IconImage name="dialog-error-symbolic" size={16} />
                <span className="cmgr-notice-text">
                  {t('containerManager.networks.connectDialog.failed')}
                  <span>{t(failure.message)}</span>
                </span>
              </div>
              {failure.detail && <pre className="cmgr-reject selectable">{failure.detail}</pre>}
            </div>
          )}
        </form>
      )}
    </Modal>
  )
}
