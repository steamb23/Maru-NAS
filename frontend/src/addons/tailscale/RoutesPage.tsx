// 경로·출구 노드 페이지: 이 NAS가 공유할 서브넷(관리 콘솔 승인 표시, LAN 서브넷 제안), 출구 노드로 제공, 쓸 출구
// 노드 고르기와 LAN 접근 허용. 바꾼 값은 창의 초안에 두고 아래 적용 막대로 한 번에 적용한다.
import { type ReactNode, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TailscaleData, TailscaleDevice } from '../../api/types.gen'
import { IconImage } from '../../icons/IconImage'
import { CommandBlock, SettingsCard, SettingsRow, SettingsSection, Switch } from '../../settings/controls'
import { ChangedMark } from './ControlParts'
import { SETTING_LABELS } from './labels'
import { type RouteError, type SettingKey, checkRoute, effective, pickExitNode, suggestedRoutes } from './settings'
import { FORWARDING_COMMAND, forwardingOff, ipv4 } from './tailscale'
import type { Control } from './useControl'

export function RoutesPage({ data, control }: { data: TailscaleData; control: Control }) {
  const { t } = useTranslation()
  const [input, setInput] = useState('')
  const [error, setError] = useState<RouteError | null>(null)
  const { prefs, draft } = control
  if (!prefs) return <p className="ts-empty">{t('tailscale.settings.unavailable')}</p>

  const routes = effective(prefs, draft, 'advertiseRoutes')
  const approved = new Set(data.self?.routes ?? [])
  const offerExit = effective(prefs, draft, 'advertiseExitNode')
  const exitNode = effective(prefs, draft, 'exitNode')
  const allowLan = effective(prefs, draft, 'exitNodeAllowLanAccess')
  const suggestions = suggestedRoutes(data, routes)
  const options = data.peers.filter((p) => p.exitNodeOption || p.exitNode)
  // 자동 선택(auto:any 꼴)처럼 기기 주소가 아닌 지금 값은 고를 수 있는 항목으로 남긴다(다시 고를 수는 없다).
  const special = prefs.exitNode !== '' && !data.peers.some((p) => p.addresses.includes(prefs.exitNode)) ? prefs.exitNode : null

  const label = (key: SettingKey) => (
    <>
      {t(SETTING_LABELS[key])}
      {control.changed.has(key) && <ChangedMark />}
    </>
  )

  const add = (value: string) => {
    const r = checkRoute(value, routes)
    if ('error' in r) {
      setError(r.error)
      return
    }
    control.set('advertiseRoutes', [...routes, r.route])
    setInput('')
    setError(null)
  }

  const exitChanged = control.changed.has('exitNode')
  const pick = (address: string) => control.update((d) => pickExitNode(prefs, d, address))

  return (
    <div className="ts-scroll ts-form">
      {forwardingOff(data) && (
        <div className="addon-banner notice ts-forwarding" role="status">
          <p>{t('tailscale.overview.forwardingOff')}</p>
          <details>
            <summary>{t('tailscale.routes.forwardingHow')}</summary>
            <p>{t('tailscale.routes.forwardingHowText')}</p>
            <CommandBlock text={FORWARDING_COMMAND} />
          </details>
        </div>
      )}

      <SettingsSection title={t('tailscale.routes.subnets')} description={t('tailscale.routes.subnetsDesc')}>
        <SettingsCard>
          {routes.length === 0 && <SettingsRow label={<span className="ts-sub">{t('tailscale.routes.none')}</span>} />}
          {routes.map((route) => {
            const advertised = prefs.advertiseRoutes.includes(route)
            return (
              <SettingsRow
                key={route}
                label={
                  <span className="ts-route">
                    <span className="ts-mono">{route}</span>
                    {!advertised && <ChangedMark />}
                    {advertised && data.tailnet && (
                      <span className={approved.has(route) ? 'badge ok' : 'badge warn'}>
                        {t(approved.has(route) ? 'tailscale.approved' : 'tailscale.pending')}
                      </span>
                    )}
                  </span>
                }
              >
                <button
                  type="button"
                  className="row-action-button"
                  aria-label={t('tailscale.routes.remove', { route })}
                  title={t('tailscale.routes.remove', { route })}
                  disabled={control.disabled}
                  onClick={() =>
                    control.set(
                      'advertiseRoutes',
                      routes.filter((r) => r !== route),
                    )
                  }
                >
                  <IconImage name="list-remove-symbolic" size={16} />
                </button>
              </SettingsRow>
            )
          })}
          <form
            className="settings-row ts-route-add"
            onSubmit={(e) => {
              e.preventDefault()
              add(input)
            }}
          >
            <input
              className="settings-input ts-input"
              value={input}
              placeholder={t('tailscale.routes.placeholder')}
              spellCheck={false}
              autoCapitalize="off"
              aria-label={t('tailscale.routes.inputLabel')}
              aria-invalid={error !== null}
              aria-describedby={error ? 'ts-route-error' : undefined}
              disabled={control.disabled}
              onChange={(e) => {
                setInput(e.target.value)
                setError(null)
              }}
            />
            <button type="submit" className="addon-button" disabled={control.disabled || input.trim() === ''}>
              {t('tailscale.routes.add')}
            </button>
          </form>
          {error && (
            <p id="ts-route-error" className="ts-field-error" role="alert">
              {t(`tailscale.routes.error.${error}`)}
            </p>
          )}
        </SettingsCard>
        {suggestions.length > 0 && (
          <div className="ts-suggest">
            <span className="ts-sub">{t('tailscale.routes.lan')}</span>
            {suggestions.map((s) => (
              <button
                key={s.subnet}
                type="button"
                className="ts-chip"
                disabled={control.disabled}
                aria-label={t('tailscale.routes.addSuggested', { route: s.subnet })}
                onClick={() => add(s.subnet)}
              >
                <IconImage name="list-add-symbolic" size={12} />
                <span className="ts-mono">{s.subnet}</span>
                <span className="ts-sub">{s.iface}</span>
              </button>
            ))}
          </div>
        )}
      </SettingsSection>

      <SettingsSection title={t('tailscale.routes.exitTitle')}>
        <SettingsCard>
          <SettingsRow
            label={
              <span className="ts-route">
                {label('advertiseExitNode')}
                {prefs.advertiseExitNode && data.tailnet && (
                  <span className={data.exitNodeApproved ? 'badge ok' : 'badge warn'}>
                    {t(data.exitNodeApproved ? 'tailscale.approved' : 'tailscale.pending')}
                  </span>
                )}
              </span>
            }
            description={t(
              exitNode !== '' && !offerExit ? 'tailscale.routes.offerExitConflict' : 'tailscale.routes.offerExitDesc',
            )}
          >
            <Switch
              checked={offerExit}
              onChange={(v) => control.set('advertiseExitNode', v)}
              label={t(SETTING_LABELS.advertiseExitNode)}
              disabled={control.disabled || (exitNode !== '' && !offerExit)}
            />
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t(SETTING_LABELS.exitNode)} description={t('tailscale.routes.useExitDesc')}>
        <SettingsCard>
          <div className="ts-radios" role="radiogroup" aria-label={t(SETTING_LABELS.exitNode)}>
            {offerExit && <p className="ts-field-warn">{t('tailscale.routes.useExitConflict')}</p>}
            <ExitOption
              name="none"
              label={t('tailscale.notUsed')}
              checked={exitNode === ''}
              changed={exitChanged}
              disabled={control.disabled}
              onPick={() => pick('')}
            />
            {special && (
              <ExitOption
                name="special"
                label={t('tailscale.routes.exitAuto', { value: special })}
                checked={exitNode === special}
                changed={exitChanged}
                disabled={control.disabled || offerExit}
                onPick={() => pick(special)}
              />
            )}
            {options.map((p) => (
              <ExitOption
                key={p.id || p.name}
                name={p.id || p.name}
                label={p.name}
                detail={<PeerDetail peer={p} />}
                checked={p.addresses.includes(exitNode)}
                changed={exitChanged}
                disabled={control.disabled || offerExit}
                onPick={() => pick(ipv4(p) ?? p.addresses[0])}
              />
            ))}
            {options.length === 0 && <p className="ts-sub ts-radios-empty">{t('tailscale.routes.noExitNodes')}</p>}
          </div>
          <SettingsRow label={label('exitNodeAllowLanAccess')} description={t('tailscale.routes.allowLanDesc')}>
            <Switch
              checked={allowLan}
              onChange={(v) => control.set('exitNodeAllowLanAccess', v)}
              label={t(SETTING_LABELS.exitNodeAllowLanAccess)}
              disabled={control.disabled || exitNode === ''}
            />
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>
    </div>
  )
}

// ExitOption은 출구 노드 항목 하나다. changed면 초안에서 새로 고른 항목이다.
function ExitOption({
  name,
  label,
  detail,
  checked,
  changed,
  disabled,
  onPick,
}: {
  name: string
  label: string
  detail?: ReactNode
  checked: boolean
  changed: boolean
  disabled: boolean
  onPick: () => void
}) {
  return (
    <label className={disabled ? 'ts-radio disabled' : 'ts-radio'}>
      <input type="radio" name="ts-exit-node" value={name} checked={checked} disabled={disabled} onChange={onPick} />
      <span className="ts-radio-text">
        <span>
          {label}
          {checked && changed && <ChangedMark />}
        </span>
        {detail}
      </span>
    </label>
  )
}

function PeerDetail({ peer }: { peer: TailscaleDevice }) {
  const { t } = useTranslation()
  const address = ipv4(peer) ?? peer.addresses[0] ?? ''
  return (
    <span className="ts-sub">
      <span className="ts-mono">{address}</span>
      {' · '}
      {peer.online ? t('tailscale.devices.online') : t('tailscale.devices.offline')}
    </span>
  )
}
