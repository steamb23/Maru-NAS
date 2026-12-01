// 기기 페이지: 테일넷 기기 표(이 NAS 먼저, 온라인 먼저), 거르기·찾기, 행의 핑 단추와 우클릭 메뉴(핑, 주소 복사).
import type { ParseKeys } from 'i18next'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TailscaleData, TailscaleDevice } from '../../api/types.gen'
import { useLanguage } from '../../i18n'
import { IconImage } from '../../icons/IconImage'
import type { ContextMenuItem } from '../../shell/contextMenu'
import { useContextMenuTrigger } from '../../shell/useContextMenuTrigger'
import { formatBytes } from '../common/format'
import {
  type DeviceFilter,
  type DeviceRow,
  daysUntil,
  filterDevices,
  ipv4,
  ipv6,
  lastSeenText,
  tailscaleState,
} from './tailscale'

const FILTERS: readonly { id: DeviceFilter; labelKey: ParseKeys }[] = [
  { id: 'all', labelKey: 'tailscale.devices.filter.all' },
  { id: 'online', labelKey: 'tailscale.devices.filter.online' },
  { id: 'exit', labelKey: 'tailscale.devices.filter.exit' },
]

interface Props {
  data: TailscaleData
  rows: readonly DeviceRow[]
  // now는 지금 시각(ms)이다(키 만료, 마지막으로 보인 때).
  now: number
  // onPing은 진단 페이지로 가서 그 주소로 핑을 보낼 준비를 한다.
  onPing: (address: string) => void
}

export function DevicesPage({ data, rows, now, onPing }: Props) {
  const { t } = useTranslation()
  const [filter, setFilter] = useState<DeviceFilter>('all')
  const [query, setQuery] = useState('')
  const connected = tailscaleState(data) === 'connected'
  const shown = filterDevices(rows, filter, query)

  const menu = useContextMenuTrigger({
    items: (el) => {
      const row = rows.find((r) => r.device.id === el.dataset.target)
      return row ? deviceMenu(row, connected, onPing) : []
    },
  })

  if (rows.length === 0) {
    return <p className="ts-empty">{t('tailscale.overview.devicesHidden')}</p>
  }

  return (
    <>
      <div className="ts-toolbar">
        <div className="ts-segments" role="group" aria-label={t('tailscale.devices.filter.label')}>
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              className="ts-segment"
              aria-pressed={filter === f.id}
              onClick={() => setFilter(f.id)}
            >
              {t(f.labelKey)}
            </button>
          ))}
        </div>
        <span className="ts-spacer" />
        <label className="ts-search">
          <IconImage name="edit-find-symbolic" size={16} />
          <input
            type="search"
            value={query}
            placeholder={t('tailscale.devices.search')}
            aria-label={t('tailscale.devices.searchLabel')}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      </div>
      <div className="ts-table-wrap">
        <table className="ts-table">
          <thead>
            <tr>
              <th>{t('tailscale.devices.col.name')}</th>
              <th>{t('tailscale.devices.col.address')}</th>
              <th>{t('tailscale.devices.col.status')}</th>
              <th className="ts-col-conn">{t('tailscale.devices.col.connection')}</th>
              <th className="ts-col-traffic">{t('tailscale.devices.col.traffic')}</th>
              <th className="tight">
                <span className="ts-visually-hidden">{t('tailscale.devices.col.actions')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((row) => (
              <DeviceTableRow
                key={row.device.id || row.device.name}
                row={row}
                connected={connected}
                now={now}
                onPing={onPing}
                handlers={menu.handlers}
              />
            ))}
          </tbody>
        </table>
        {shown.length === 0 && <p className="ts-empty">{t('tailscale.devices.noMatch')}</p>}
      </div>
    </>
  )
}

function DeviceTableRow({
  row,
  connected,
  now,
  onPing,
  handlers,
}: {
  row: DeviceRow
  connected: boolean
  now: number
  onPing: (address: string) => void
  handlers: ReturnType<typeof useContextMenuTrigger>['handlers']
}) {
  const { t } = useTranslation()
  const language = useLanguage()
  const { device: d, self } = row
  const v4 = ipv4(d)
  const target = v4 ?? ipv6(d)
  const expiryDays = daysUntil(d.keyExpiry, now)
  const expired = d.expired === true || (expiryDays !== null && expiryDays < 0)
  const seen = !d.online && d.lastSeen ? lastSeenText(d.lastSeen, now, language) : null
  const owner = d.owner ?? (d.tags && d.tags.length > 0 ? d.tags.join(', ') : '')
  const canPing = connected && !self && d.online && target !== undefined
  const connection = connectionLabel(d)

  return (
    <tr data-target={d.id} tabIndex={0} {...handlers}>
      <td>
        <div className="ts-name">
          <span className="ts-ellipsis">{d.name}</span>
          {self && <span className="badge">{t('tailscale.devices.self')}</span>}
          {d.exitNode && <span className="badge accent">{t('tailscale.devices.exitNodeInUse')}</span>}
          {!d.exitNode && d.exitNodeOption && <span className="badge">{t('tailscale.devices.exitNode')}</span>}
          {(d.routes?.length ?? 0) > 0 && <span className="badge">{t('tailscale.devices.subnet')}</span>}
          {expired && <span className="badge crit">{t('tailscale.devices.keyExpired')}</span>}
        </div>
        <div className="ts-sub">{owner ? `${d.os} · ${owner}` : d.os}</div>
      </td>
      <td className="ts-mono">{v4 ?? ipv6(d) ?? ''}</td>
      <td>
        <span className="ts-cell-state">
          <span className={`status-dot ${d.online ? 'ok' : 'idle'}`} aria-hidden="true" />
          {d.online ? t('tailscale.devices.online') : (seen ?? t('tailscale.devices.offline'))}
        </span>
      </td>
      <td className="ts-col-conn">
        {!self && d.online && connection.key && t(connection.key, { relay: connection.relay })}
      </td>
      <td className="ts-col-traffic ts-num">
        {self || !d.online ? (
          <span className="ts-sub">{t('tailscale.none')}</span>
        ) : (
          <>
            <div>{t('tailscale.devices.rx', { size: formatBytes(d.rxBytes, language) })}</div>
            <div className="ts-sub">{t('tailscale.devices.tx', { size: formatBytes(d.txBytes, language) })}</div>
          </>
        )}
      </td>
      <td className="tight">
        <div className="row-actions">
          {canPing && (
            <button
              type="button"
              className="row-action-button"
              aria-label={t('actions.rowLabel', { action: t('tailscale.devices.ping'), name: d.name })}
              title={t('tailscale.devices.ping')}
              onClick={() => onPing(target)}
            >
              <IconImage name="utilities-system-monitor-symbolic" size={16} />
            </button>
          )}
        </div>
      </td>
    </tr>
  )
}

// connectionLabel은 연결 칸의 문구 키다. 경로를 모르면 키가 없다.
function connectionLabel(d: TailscaleDevice): { key: ParseKeys | null; relay?: string } {
  switch (d.connection) {
    case 'direct':
      return { key: 'tailscale.conn.direct' }
    case 'relay':
      return d.relay ? { key: 'tailscale.conn.relayVia', relay: d.relay } : { key: 'tailscale.conn.relay' }
    case 'peer-relay':
      return { key: 'tailscale.conn.peerRelay' }
    case 'idle':
      return { key: 'tailscale.conn.idle' }
    default:
      return { key: null }
  }
}

// deviceMenu는 기기 행의 우클릭 메뉴다. 클립보드를 쓸 수 없는 환경(평문 HTTP 등)이면 복사 항목을 뺀다.
function deviceMenu(row: DeviceRow, connected: boolean, onPing: (address: string) => void): ContextMenuItem[] {
  const d = row.device
  const items: ContextMenuItem[] = []
  const target = ipv4(d) ?? ipv6(d)
  if (connected && !row.self && d.online && target) {
    items.push({ kind: 'action', id: 'ping', labelKey: 'tailscale.devices.ping', onSelect: () => onPing(target) })
  }
  if (navigator.clipboard) {
    const copy = (id: string, labelKey: ParseKeys, text: string | undefined) => {
      if (text) items.push({ kind: 'action', id, labelKey, detail: text, onSelect: () => void navigator.clipboard.writeText(text) })
    }
    if (items.length > 0) items.push({ kind: 'separator', id: 'sep' })
    copy('ipv4', 'tailscale.copy.ipv4', ipv4(d))
    copy('ipv6', 'tailscale.copy.ipv6', ipv6(d))
    copy('dns', 'tailscale.copy.dns', d.dnsName || undefined)
  }
  return items
}
