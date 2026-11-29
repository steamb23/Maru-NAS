// 새 네트워크 대화상자(시안 N3): 이름, 드라이버(bridge, macvlan, ipvlan), macvlan·ipvlan의 상위 인터페이스와 모드, bridge의
// 내부 전용, 고급 IP 설정(IPv4 서브넷·게이트웨이·IP 범위·보조 주소, IPv6). 칸의 오류는 백엔드와 같은 규칙으로 바로 보이고,
// docker가 거절하면 그 출력을 보인 뒤 입력으로 돌아갈 수 있다.
import type { ParseKeys } from 'i18next'
import { type FormEvent, type ReactNode, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError } from '../../api/client'
import type { ComposeNetwork } from '../../api/types.gen'
import { IconImage } from '../../icons/IconImage'
import { CopyButton } from '../../shell/CopyButton'
import { Modal } from '../../shell/Modal'
import { rejectedDetail } from './api'
import {
  EMPTY_NETWORK_FORM,
  NETWORK_DRIVERS,
  NETWORK_MODES,
  type NetworkDriver,
  type NetworkField,
  type NetworkFieldError,
  type NetworkForm,
  checkNetworkForm,
  networkErrorKey,
  networkInput,
} from './networks'
import { createNetwork, fetchNetworkInterfaces } from './networksApi'
import { useLoad } from './useProjects'

// 입력칸의 예시 값(번역하지 않는 주소 형식).
const PLACEHOLDERS: Partial<Record<NetworkField, string>> = {
  parent: 'eth0',
  subnet: '10.30.0.0/24',
  gateway: '10.30.0.1',
  ipRange: '10.30.0.128/25',
  auxAddresses: 'nas=10.30.0.5',
  subnet6: 'fd00:30::/64',
  gateway6: 'fd00:30::1',
}

// 고급 IP 설정에 있는 칸.
const ADVANCED_FIELDS: readonly NetworkField[] = ['subnet', 'gateway', 'ipRange', 'auxAddresses', 'subnet6', 'gateway6']

type Stage = { kind: 'form' } | { kind: 'running' } | { kind: 'failed'; message: ParseKeys; detail?: string }

interface Props {
  open: boolean
  // networks는 지금 있는 네트워크다(같은 이름을 막는다).
  networks: readonly Pick<ComposeNetwork, 'name'>[]
  onCancel: () => void
  onCreated: (name: string) => void
}

export function NetworkCreateDialog({ open, networks, onCancel, onCreated }: Props) {
  const { t } = useTranslation()
  const id = useId()
  const nameRef = useRef<HTMLInputElement>(null)
  const [form, setForm] = useState<NetworkForm>(EMPTY_NETWORK_FORM)
  const [advanced, setAdvanced] = useState(false)
  const [stage, setStage] = useState<Stage>({ kind: 'form' })
  // takenNow는 서버가 이미 있다고 알린 이름이다(목록을 다시 받기 전).
  const [takenNow, setTakenNow] = useState<string | null>(null)
  // 열 때마다 비운다.
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setForm(EMPTY_NETWORK_FORM)
      setAdvanced(false)
      setStage({ kind: 'form' })
      setTakenNow(null)
    }
  }

  const errors = checkNetworkForm(form, (name) => name === takenNow || networks.some((n) => n.name === name))
  const ok = Object.keys(errors).length === 0
  const busy = stage.kind === 'running'
  const set = <K extends keyof NetworkForm>(key: K, value: NetworkForm[K]) => setForm((f) => ({ ...f, [key]: value }))

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!ok || busy) return
    const name = form.name.trim()
    setStage({ kind: 'running' })
    try {
      await createNetwork(name, networkInput(form))
      onCreated(name)
    } catch (err) {
      if (err instanceof ApiError && err.code === 'compose_name_taken') {
        setTakenNow(name)
        setStage({ kind: 'form' })
        return
      }
      setStage({ kind: 'failed', message: networkErrorKey(err), detail: rejectedDetail(err) })
    }
  }

  // field는 입력칸 하나와 그 아래 오류 한 줄이다. 비어 있어 만들 수 없는 것(required)은 문구를 보이지 않는다.
  const field = (key: NetworkField, label: string, input: (p: InputProps) => ReactNode) => {
    const error = errors[key]
    const shownError: Exclude<NetworkFieldError, 'required'> | null = error && error !== 'required' ? error : null
    const errorId = `${id}-${key}-error`
    return (
      <div className="cmgr-net-field">
        <label className="cmgr-field">
          {label}
          {input({
            'aria-invalid': shownError !== null,
            'aria-describedby': shownError ? errorId : undefined,
          })}
        </label>
        {shownError && (
          <p id={errorId} className="cmgr-field-error">
            {t(`containerManager.networks.errors.${shownError}`)}
          </p>
        )}
      </div>
    )
  }
  const text = (key: Exclude<NetworkField, 'mode'>, label: string, extra?: { list?: string; disabled?: boolean }) =>
    field(key, label, (p) => (
      <input
        {...p}
        ref={key === 'name' ? nameRef : undefined}
        className="cmgr-input cmgr-mono"
        value={form[key]}
        placeholder={PLACEHOLDERS[key]}
        autoComplete="off"
        spellCheck={false}
        maxLength={key === 'auxAddresses' ? 2048 : 128}
        list={extra?.list}
        disabled={busy || extra?.disabled}
        onChange={(e) => set(key, e.target.value)}
      />
    ))

  const usesParent = form.driver !== 'bridge'
  // 고급 IP 설정의 칸에 오류가 있으면 접지 않는다(만들기가 왜 꺼졌는지 보이게).
  const advancedError = ADVANCED_FIELDS.some((k) => errors[k] !== undefined && errors[k] !== 'required')
  const showAdvanced = advanced || advancedError
  const modes = NETWORK_MODES[form.driver]
  const failed = stage.kind === 'failed' ? stage : null

  return (
    <Modal
      open={open}
      onCancel={busy ? undefined : onCancel}
      title={t('containerManager.networks.create.title')}
      size={{ width: 480 }}
      className="cmgr-net-create"
      initialFocus={nameRef}
      footer={
        failed ? (
          <>
            {failed.detail && (
              <CopyButton text={failed.detail} label={t('containerManager.output.copy')} className="addon-button" />
            )}
            <span className="cmgr-spacer" />
            <button type="button" className="addon-button" onClick={onCancel}>
              {t('dialog.close')}
            </button>
            <button type="button" className="addon-button primary" onClick={() => setStage({ kind: 'form' })}>
              {t('containerManager.networks.create.fix')}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="addon-button" disabled={busy} onClick={onCancel}>
              {t('dialog.cancel')}
            </button>
            <button type="submit" form={`${id}-form`} className="addon-button primary" disabled={!ok || busy}>
              {busy && <span className="cmgr-spinner" aria-hidden="true" />}
              {t(busy ? 'containerManager.networks.create.creating' : 'containerManager.networks.create.submit')}
            </button>
          </>
        )
      }
    >
      {failed ? (
        <div className="cmgr-net-failed">
          <div className="cmgr-notice error" role="alert">
            <IconImage name="dialog-error-symbolic" size={16} />
            <span className="cmgr-notice-text">
              {t('containerManager.networks.create.failed', { name: form.name.trim() })}
              <span>{t(failed.message)}</span>
            </span>
          </div>
          {failed.detail && <pre className="cmgr-output selectable cmgr-net-output">{failed.detail}</pre>}
        </div>
      ) : (
        <form id={`${id}-form`} className="cmgr-form cmgr-net-form" onSubmit={(e) => void submit(e)}>
          {text('name', t('containerManager.networks.create.name'))}
          <label className="cmgr-field">
            {t('containerManager.networks.create.driver')}
            <select
              className="cmgr-input"
              value={form.driver}
              disabled={busy}
              onChange={(e) => setForm((f) => ({ ...f, driver: e.target.value as NetworkDriver, mode: '' }))}
            >
              {NETWORK_DRIVERS.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </label>
          {usesParent && (
            <div className="cmgr-net-row">
              <ParentField
                listId={`${id}-interfaces`}
                render={(list) => text('parent', t('containerManager.networks.create.parent'), { list })}
              />
              <label className="cmgr-field">
                {t('containerManager.networks.create.mode')}
                <select className="cmgr-input" value={form.mode} disabled={busy} onChange={(e) => set('mode', e.target.value)}>
                  <option value="">{t('containerManager.networks.create.modeDefault')}</option>
                  {modes.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}
          {!usesParent && (
            <label className="cmgr-net-check">
              <input
                type="checkbox"
                className="cmgr-check"
                checked={form.internal}
                disabled={busy}
                onChange={(e) => set('internal', e.target.checked)}
              />
              {t('containerManager.networks.create.internal')}
            </label>
          )}
          <button
            type="button"
            className="cmgr-net-disclosure"
            aria-expanded={showAdvanced}
            aria-controls={`${id}-advanced`}
            onClick={() => setAdvanced(!showAdvanced)}
          >
            <IconImage name="pan-end-symbolic" size={14} />
            {t('containerManager.networks.create.advanced')}
          </button>
          {showAdvanced && (
            <div id={`${id}-advanced`} className="cmgr-net-advanced">
              <div className="cmgr-net-row">
                {text('subnet', t('containerManager.networks.create.subnet'))}
                {text('gateway', t('containerManager.networks.create.gateway'))}
              </div>
              {text('ipRange', t('containerManager.networks.create.ipRange'))}
              {text('auxAddresses', t('containerManager.networks.create.aux'))}
              <label className="cmgr-net-check">
                <input
                  type="checkbox"
                  className="cmgr-check"
                  checked={form.ipv6}
                  disabled={busy}
                  onChange={(e) => set('ipv6', e.target.checked)}
                />
                {t('containerManager.networks.create.ipv6')}
              </label>
              {form.ipv6 && (
                <div className="cmgr-net-row">
                  {text('subnet6', t('containerManager.networks.create.subnet6'))}
                  {text('gateway6', t('containerManager.networks.create.gateway6'))}
                </div>
              )}
            </div>
          )}
        </form>
      )}
    </Modal>
  )
}

interface InputProps {
  'aria-invalid': boolean
  'aria-describedby': string | undefined
}

// ParentField는 상위 인터페이스 칸이다. OMV가 알려 준 장치를 고르기 목록(datalist)으로 붙이고, 목록에 없는 장치(VLAN 등)도
// 직접 적을 수 있다. 목록은 이 칸이 보일 때 받는다.
function ParentField({ listId, render }: { listId: string; render: (list: string) => ReactNode }) {
  const load = useLoad('network-interfaces', (signal) => fetchNetworkInterfaces(signal))
  const interfaces = load.state.status === 'ready' ? load.state.data.interfaces : []
  return (
    <>
      {render(listId)}
      <datalist id={listId}>
        {interfaces.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
    </>
  )
}
