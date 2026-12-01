// 설정 페이지: 일반(기기 이름, 업데이트), 연결(DNS, 서브넷 경로 받기, 들어오는 연결 막기), 원격 접속(Tailscale SSH),
// 고급(웹 화면, SNAT, 상태 기반 필터링, 읽기 전용인 방화벽 규칙 관리·운영자 계정), 계정(로그아웃). 바꾼 값은 창의
// 초안에 두고 아래 적용 막대로 한 번에 적용한다.
import type { ParseKeys } from 'i18next'
import { useTranslation } from 'react-i18next'
import type { TailscaleData } from '../../api/types.gen'
import { SettingsCard, SettingsRow, SettingsSection, Switch } from '../../settings/controls'
import { ChangedMark } from './ControlParts'
import { SETTING_LABELS } from './labels'
import { type Draft, type SettingKey, effective, lanOverlaps, validHostname } from './settings'
import type { Control } from './useControl'

// BoolKey는 켜기·끄기 설정이다.
type BoolKey = { [K in SettingKey]-?: NonNullable<Draft[K]> extends boolean ? K : never }[SettingKey]

const NETFILTER_KEYS: Record<string, ParseKeys> = {
  on: 'tailscale.settings.netfilterOn',
  nodivert: 'tailscale.settings.netfilterNoDivert',
  off: 'tailscale.settings.netfilterOff',
}

export function SettingsPage({ data, control }: { data: TailscaleData; control: Control }) {
  const { t } = useTranslation()
  const { prefs, draft } = control
  if (!prefs) return <p className="ts-empty">{t('tailscale.settings.unavailable')}</p>

  const hostname = effective(prefs, draft, 'hostname')
  const hostnameOk = validHostname(hostname)
  const overlaps = effective(prefs, draft, 'acceptRoutes') ? lanOverlaps(data) : []

  const label = (key: SettingKey) => (
    <>
      {t(SETTING_LABELS[key])}
      {control.changed.has(key) && <ChangedMark />}
    </>
  )

  const toggle = (key: BoolKey, description: ParseKeys) => (
    <SettingsRow label={label(key)} description={t(description)}>
      <Switch
        checked={effective(prefs, draft, key)}
        onChange={(v) => control.set(key, v)}
        label={t(SETTING_LABELS[key])}
        disabled={control.disabled}
      />
    </SettingsRow>
  )

  return (
    <div className="ts-scroll ts-form">
      <SettingsSection title={t('tailscale.settings.general')}>
        <SettingsCard>
          <SettingsRow label={label('hostname')} description={t('tailscale.settings.hostnameDesc')}>
            <input
              className="settings-input ts-input"
              value={hostname}
              placeholder={data.self?.hostName}
              spellCheck={false}
              autoCapitalize="off"
              maxLength={63}
              aria-label={t(SETTING_LABELS.hostname)}
              aria-invalid={!hostnameOk}
              aria-describedby={hostnameOk ? undefined : 'ts-hostname-error'}
              disabled={control.disabled}
              onChange={(e) => control.set('hostname', e.target.value)}
            />
          </SettingsRow>
          {!hostnameOk && (
            <p id="ts-hostname-error" className="ts-field-error" role="alert">
              {t('tailscale.settings.hostnameInvalid')}
            </p>
          )}
          {toggle('updateCheck', 'tailscale.settings.updateCheckDesc')}
          {toggle('autoUpdate', 'tailscale.settings.autoUpdateDesc')}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t('tailscale.settings.connection')}>
        <SettingsCard>
          {toggle('acceptDns', 'tailscale.settings.acceptDnsDesc')}
          {toggle('acceptRoutes', 'tailscale.settings.acceptRoutesDesc')}
          {overlaps.map((o) => (
            <p key={`${o.device}-${o.route}`} className="ts-field-warn">
              {t('tailscale.apply.warn.lanOverlap', { ...o })}
            </p>
          ))}
          {toggle('shieldsUp', 'tailscale.settings.shieldsUpDesc')}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t('tailscale.settings.remote')}>
        <SettingsCard>{toggle('ssh', 'tailscale.settings.sshDesc')}</SettingsCard>
      </SettingsSection>

      <SettingsSection title={t('tailscale.settings.advanced')}>
        <SettingsCard>
          {toggle('webClient', 'tailscale.settings.webClientDesc')}
          {toggle('snatSubnetRoutes', 'tailscale.settings.snatDesc')}
          {toggle('statefulFiltering', 'tailscale.settings.statefulDesc')}
          <SettingsRow label={t('tailscale.settings.netfilter')} description={t('tailscale.settings.readOnly')}>
            <span className="ts-sub">
              {NETFILTER_KEYS[prefs.netfilterMode] ? t(NETFILTER_KEYS[prefs.netfilterMode]) : prefs.netfilterMode}
            </span>
          </SettingsRow>
          <SettingsRow
            label={t('tailscale.settings.operator')}
            description={prefs.operator ? t('tailscale.settings.operatorWarn') : t('tailscale.settings.readOnly')}
          >
            <span className="ts-sub">{prefs.operator || t('tailscale.none')}</span>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      {data.tailnet && (
        <SettingsSection title={t('tailscale.settings.account')}>
          <SettingsCard>
            <SettingsRow label={data.self?.owner || data.tailnet.name} description={data.tailnet.magicDnsSuffix}>
              <button type="button" className="addon-button danger" disabled={control.disabled} onClick={control.logout}>
                {t('tailscale.settings.logout')}
              </button>
            </SettingsRow>
          </SettingsCard>
        </SettingsSection>
      )}
    </div>
  )
}
