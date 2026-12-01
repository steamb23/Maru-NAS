// Tailscale 설정의 이름 문구 키. 경로·설정 페이지와 적용 확인이 함께 쓴다.
import type { ParseKeys } from 'i18next'
import type { SettingKey } from './settings'

export const SETTING_LABELS: Record<SettingKey, ParseKeys> = {
  hostname: 'tailscale.settings.hostname',
  acceptDns: 'tailscale.settings.acceptDns',
  acceptRoutes: 'tailscale.settings.acceptRoutes',
  shieldsUp: 'tailscale.settings.shieldsUp',
  advertiseRoutes: 'tailscale.routes.subnets',
  advertiseExitNode: 'tailscale.routes.offerExit',
  exitNode: 'tailscale.routes.useExit',
  exitNodeAllowLanAccess: 'tailscale.routes.allowLan',
  ssh: 'tailscale.settings.ssh',
  autoUpdate: 'tailscale.settings.autoUpdate',
  updateCheck: 'tailscale.settings.updateCheck',
  webClient: 'tailscale.settings.webClient',
  snatSubnetRoutes: 'tailscale.settings.snat',
  statefulFiltering: 'tailscale.settings.stateful',
}
