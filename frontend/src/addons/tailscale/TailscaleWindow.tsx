// Tailscale 창(시안 A: 왼쪽 사이드바). 창은 사이드바·폴링·상태 갈림과 조작 상태(useControl)만 맡고, 페이지는
// 파일마다 둔다. 경로·설정 페이지는 창의 초안 하나를 함께 쓰고 아래 적용 막대로 한 번에 적용한다.
// tailscaled에 닿지 못하면(daemon: stopped) 사이드바 없이 안내만 보인다. CLI가 없는 경우(capability tool_missing)는
// 셸이 창 대신 AddonUnavailable을 그린다.
import type { ParseKeys } from 'i18next'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useLanguage } from '../../i18n'
import { IconImage } from '../../icons/IconImage'
import type { IconName } from '../../icons/resolver'
import { CopyButton } from '../../shell/CopyButton'
import { SidebarLayout } from '../../shell/SidebarLayout'
import type { WindowViewProps } from '../types'
import { PendingBar, ReadOnlyBanner } from './ControlParts'
import { DevicesPage } from './DevicesPage'
import { DiagnosticsPage } from './DiagnosticsPage'
import { OverviewPage } from './OverviewPage'
import { RoutesPage } from './RoutesPage'
import { SettingsPage } from './SettingsPage'
import type { SettingKey } from './settings'
import { ADMIN_CONSOLE_URL, DAEMON_START_COMMAND, countDevices, deviceRows } from './tailscale'
import { useControl } from './useControl'
import { useMinuteNow, useTailscaleDetail } from './useTailscale'

export type Page = 'overview' | 'devices' | 'routes' | 'settings' | 'diagnostics'

const PAGES: readonly { id: Page; labelKey: ParseKeys; icon: IconName }[] = [
  { id: 'overview', labelKey: 'tailscale.nav.overview', icon: 'view-grid-symbolic' },
  { id: 'devices', labelKey: 'tailscale.nav.devices', icon: 'network-server-symbolic' },
  { id: 'routes', labelKey: 'tailscale.nav.routes', icon: 'network-wired-symbolic' },
  { id: 'settings', labelKey: 'tailscale.nav.settings', icon: 'preferences-system-symbolic' },
  { id: 'diagnostics', labelKey: 'tailscale.nav.diagnostics', icon: 'utilities-system-monitor-symbolic' },
]

// ROUTE_KEYS는 경로·출구 노드 페이지의 설정이다(나머지는 설정 페이지). 사이드바에 페이지마다 바뀐 수를 보인다.
const ROUTE_KEYS: ReadonlySet<SettingKey> = new Set([
  'advertiseRoutes',
  'advertiseExitNode',
  'exitNode',
  'exitNodeAllowLanAccess',
])

// 창이 이보다 좁으면 사이드바를 숨기고 메뉴 단추로 덮어 연다(SidebarLayout).
const NARROW_WIDTH = 640

export function TailscaleWindow({ active }: WindowViewProps) {
  const { t } = useTranslation()
  const language = useLanguage()
  const { data, status, refresh, refreshing } = useTailscaleDetail(active)
  const control = useControl(data, refresh)
  const now = useMinuteNow(active)
  const [page, setPage] = useState<Page>('overview')
  // 기기 표에서 "핑 보내기"를 고르면 진단 페이지가 그 기기를 골라 둔다.
  const [pingTarget, setPingTarget] = useState<string | null>(null)
  const stale = status === 'disconnected'

  if (!data) {
    return (
      <div className="ts-window ts-blank">
        {stale && (
          <p className="addon-banner" role="status">
            {t('addonWindow.disconnected')}
          </p>
        )}
      </div>
    )
  }

  if (data.daemon === 'stopped') {
    return (
      <div className="ts-window ts-center">
        {stale && (
          <p className="addon-banner" role="status">
            {t('addonWindow.disconnected')}
          </p>
        )}
        <p className="ts-state">
          <span className="status-dot crit" aria-hidden="true" />
          {t('tailscale.state.daemonDown')}
        </p>
        <p className="ts-sub">{t('tailscale.daemonDown.description')}</p>
        <div className="ts-command">
          <pre className="selectable">{DAEMON_START_COMMAND}</pre>
          <CopyButton text={DAEMON_START_COMMAND} label={t('tailscale.daemonDown.copy')} />
        </div>
        <button type="button" className="addon-button" disabled={refreshing} onClick={refresh}>
          {t('tailscale.daemonDown.retry')}
        </button>
      </div>
    )
  }

  const rows = deviceRows(data, language)
  const counts = countDevices(rows)
  const current = PAGES.find((p) => p.id === page) ?? PAGES[0]
  const routeChanges = [...control.changed].filter((k) => ROUTE_KEYS.has(k)).length
  const changes: Partial<Record<Page, number>> = {
    routes: routeChanges,
    settings: control.changed.size - routeChanges,
  }

  const nav = (
    <>
      {PAGES.map((p) => (
        <button
          key={p.id}
          type="button"
          className="sidebar-nav-item"
          aria-current={p.id === page ? 'page' : undefined}
          onClick={() => setPage(p.id)}
        >
          <IconImage name={p.icon} size={16} />
          <span>{t(p.labelKey)}</span>
          {p.id === 'devices' && rows.length > 0 && <span className="ts-count">{rows.length}</span>}
          {(changes[p.id] ?? 0) > 0 && (
            <span className="ts-count changed" title={t('tailscale.draft.count', { count: changes[p.id] })}>
              {changes[p.id]}
            </span>
          )}
        </button>
      ))}
      <div className="ts-nav-spacer" />
      {data.tailnet?.adminConsole && (
        <a className="sidebar-nav-item ts-nav-link" href={ADMIN_CONSOLE_URL} target="_blank" rel="noopener noreferrer">
          <IconImage name="external-link-symbolic" size={16} />
          <span>{t('tailscale.nav.adminConsole')}</span>
        </a>
      )}
    </>
  )

  return (
    <SidebarLayout
      className="ts-window"
      narrowWidth={NARROW_WIDTH}
      navLabel={t('tailscale.nav.label')}
      nav={nav}
      header={
        <>
          <h2 className="sidebar-title">{t(current.labelKey)}</h2>
          {page === 'overview' && data.tailnet && <span className="ts-sub ts-mono">{data.tailnet.magicDnsSuffix}</span>}
          {page === 'devices' && rows.length > 0 && (
            <span className="ts-sub">{t('tailscale.devices.summary', { online: counts.online, total: counts.total })}</span>
          )}
        </>
      }
    >
      <div className={stale ? 'ts-page stale' : 'ts-page'}>
        {stale && (
          <p className="addon-banner" role="status">
            {t('addonWindow.disconnected')}
          </p>
        )}
        {!stale && (data.failedSources?.length ?? 0) > 0 && (
          <p className="addon-banner notice" role="status">
            {t('addonWindow.partial')}
          </p>
        )}
        {(page === 'routes' || page === 'settings') && <ReadOnlyBanner control={control} />}
        {page === 'overview' && <OverviewPage data={data} counts={counts} now={now} control={control} />}
        {page === 'devices' && (
          <DevicesPage
            data={data}
            rows={rows}
            now={now}
            onPing={(address) => {
              setPingTarget(address)
              setPage('diagnostics')
            }}
          />
        )}
        {page === 'routes' && <RoutesPage data={data} control={control} />}
        {page === 'settings' && <SettingsPage data={data} control={control} />}
        {page === 'diagnostics' && <DiagnosticsPage data={data} target={pingTarget} onTarget={setPingTarget} />}
        {(page === 'routes' || page === 'settings') && <PendingBar control={control} />}
      </div>
    </SidebarLayout>
  )
}
