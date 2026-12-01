// 설정 적용 확인의 내용: 바뀌는 설정마다 이름, 지금 값 → 새 값, 그 설정의 경고.
import { useTranslation } from 'react-i18next'
import type { TailscaleData, TailscalePrefs, TailscaleSettings } from '../../api/types.gen'
import { SETTING_LABELS } from './labels'
import { SETTING_KEYS, type SettingKey, type SettingWarning } from './settings'

interface Props {
  data: TailscaleData
  prefs: TailscalePrefs
  diff: TailscaleSettings
  warnings: readonly SettingWarning[]
}

export function ApplyConfirm({ data, prefs, diff, warnings }: Props) {
  const { t } = useTranslation()
  const keys = SETTING_KEYS.filter((k) => diff[k] !== undefined)

  // exitName은 출구 노드 값의 이름이다(기기 이름, 없으면 값 그대로, 빈 값은 "사용 안 함").
  const exitName = (address: string) =>
    address === '' ? t('tailscale.notUsed') : (data.peers.find((p) => p.addresses.includes(address))?.name ?? address)

  const value = (key: SettingKey): string[] => {
    const from = prefs[key]
    const to = diff[key]
    if (key === 'advertiseRoutes') {
      const before = prefs.advertiseRoutes
      const after = diff.advertiseRoutes ?? []
      const added = after.filter((r) => !before.includes(r))
      const removed = before.filter((r) => !after.includes(r))
      const lines: string[] = []
      if (added.length > 0) lines.push(t('tailscale.apply.added', { routes: added.join(', ') }))
      if (removed.length > 0) lines.push(t('tailscale.apply.removed', { routes: removed.join(', ') }))
      return lines
    }
    if (key === 'exitNode') return [t('tailscale.apply.fromTo', { from: exitName(prefs.exitNode), to: exitName(diff.exitNode ?? '') })]
    if (key === 'hostname') {
      const name = (s: string) => (s === '' ? t('tailscale.apply.osName') : s)
      return [t('tailscale.apply.fromTo', { from: name(prefs.hostname), to: name(diff.hostname ?? '') })]
    }
    const onOff = (v: unknown): string => t(v ? 'tailscale.on' : 'tailscale.off')
    return [t('tailscale.apply.fromTo', { from: onOff(from), to: onOff(to) })]
  }

  const warningText = (w: SettingWarning): string => {
    switch (w.kind) {
      case 'lanOverlap':
        return t('tailscale.apply.warn.lanOverlap', { ...w.overlap })
      case 'exitNode':
        return t('tailscale.apply.warn.exitNode', { name: w.name })
      case 'shieldsUpRemote':
        return t('tailscale.apply.warn.shieldsUpRemote')
      case 'ssh':
        return t('tailscale.apply.warn.ssh')
      case 'exitNodeNoLan':
        return t('tailscale.apply.warn.exitNodeNoLan')
      case 'forwarding':
        return t('tailscale.apply.warn.forwarding')
      case 'autoUpdate':
        return t('tailscale.apply.warn.autoUpdate')
      case 'acceptDns':
        return t('tailscale.apply.warn.acceptDns')
    }
  }

  return (
    <ul className="ts-changes">
      {keys.map((key) => (
        <li key={key}>
          <span className="ts-change-name">{t(SETTING_LABELS[key])}</span>
          {value(key).map((line) => (
            <span key={line} className="ts-change-value">
              {line}
            </span>
          ))}
          {warnings
            .filter((w) => w.key === key)
            .map((w, i) => (
              <span key={i} className="ts-dialog-warn">
                {warningText(w)}
              </span>
            ))}
        </li>
      ))}
    </ul>
  )
}
