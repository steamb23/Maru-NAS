// Tailscale 위젯: 연결 상태와 이 NAS의 IPv4, 2줄 이상이면 기기 수·출구 노드·경고(키 만료, 건강 경고). 위젯은 status만
// 받으므로(detail 없음) 서브넷 승인 같은 설정 값은 보이지 않고, 핑도 보내지 않는다.
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useLanguage } from '../../i18n'
import { widgetCapacity } from '../common/widgetRows'
import type { WidgetViewProps } from '../types'
import {
  KEY_EXPIRY_WARN_DAYS,
  countDevices,
  daysUntil,
  deviceRows,
  exitNodeInUse,
  ipv4,
  stateTone,
  tailscaleState,
} from './tailscale'
import { useMinuteNow, useTailscaleStatus } from './useTailscale'

// 한 줄(.widget-line 20px)과 줄 사이 간격(.addon-widget의 gap)이다.
const ITEM_HEIGHT = 20
const ITEM_GAP = 6

export function TailscaleWidget({ active, size }: WidgetViewProps) {
  const { t } = useTranslation()
  const language = useLanguage()
  const { data, status } = useTailscaleStatus(active)
  const now = useMinuteNow(active)
  const stale = status === 'disconnected'
  const capacity = widgetCapacity(size.rows, ITEM_HEIGHT, ITEM_GAP)

  const lines: ReactNode[] = []
  if (data) {
    const state = tailscaleState(data)
    const connected = state === 'connected'
    const address = connected && data.self ? ipv4(data.self) : undefined
    const label =
      state === 'daemonDown'
        ? t('tailscale.widget.daemonDown')
        : connected && data.health.length > 0
          ? t('tailscale.state.connectedWarn', { count: data.health.length })
          : t(`tailscale.state.${state}`)
    // 첫 줄: 한 줄 위젯에서 좁으면(2칸) 연결되었을 때 주소만 보인다.
    const compact = size.rows === 1 && size.cols <= 2 && address !== undefined
    lines.push(
      <div key="state" className="widget-line">
        <span className={`status-dot ${stateTone(state, data.health)}`} aria-hidden="true" />
        <span className={compact ? 'widget-name ts-mono' : state === 'needsLogin' ? 'widget-name level-warn' : 'widget-name'}>
          {compact ? address : label}
        </span>
        {!compact && address && <span className="widget-detail ts-mono">{address}</span>}
      </div>,
    )
    // 키 만료 경고는 줄이 모자라도 보이게 상태 바로 아래에 둔다.
    const days = daysUntil(data.self?.keyExpiry, now)
    if (days !== null && days < KEY_EXPIRY_WARN_DAYS && data.tailnet) {
      lines.push(
        <div key="key" className="widget-line">
          <span className="widget-name level-warn">
            {days < 0 ? t('tailscale.widget.keyExpired') : t('tailscale.widget.keyExpires', { count: days })}
          </span>
        </div>,
      )
    }
    if (connected) {
      const counts = countDevices(deviceRows(data, language))
      lines.push(
        <div key="devices" className="widget-line">
          <span className="widget-name">{t('tailscale.widget.devices')}</span>
          <span className="widget-value">{t('tailscale.widget.online', { online: counts.online, total: counts.total })}</span>
        </div>,
      )
      const exit = exitNodeInUse(data)
      lines.push(
        <div key="exit" className="widget-line">
          <span className="widget-name">{t('tailscale.widget.exitNode')}</span>
          <span className="widget-detail">{exit ? exit.name : t('tailscale.notUsed')}</span>
        </div>,
      )
    }
  }

  return (
    <div className={stale ? 'addon-widget stale' : 'addon-widget'}>
      {stale && (
        <p className="widget-status" role="status">
          {t('widgets.disconnected')}
        </p>
      )}
      {lines.slice(0, stale ? capacity - 1 : capacity)}
    </div>
  )
}
