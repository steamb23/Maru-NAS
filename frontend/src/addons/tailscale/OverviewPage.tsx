// 개요 페이지: 연결 상태, 이 기기의 주소·버전·키 만료, 네트워크 역할(서브넷 공유·출구 노드), 기기 수, 건강 경고.
// 관리 콘솔 승인 여부는 테일넷에 로그인했을 때만 보인다(로그아웃 상태의 status에는 승인된 경로가 없다).
// 연결 상태 옆에 연결 스위치(로그인하지 않았으면 로그인 단추)를 둔다.
import { useTranslation } from 'react-i18next'
import type { TailscaleData } from '../../api/types.gen'
import { useLanguage } from '../../i18n'
import { Switch } from '../../settings/controls'
import { CopyButton } from '../../shell/CopyButton'
import { formatDateTime } from '../common/format'
import {
  type DeviceCounts,
  KEY_EXPIRY_WARN_DAYS,
  advertisedRoutes,
  daysUntil,
  exitNodeInUse,
  forwardingOff,
  ipv4,
  ipv6,
  stateTone,
  tailscaleState,
} from './tailscale'
import type { Control } from './useControl'

interface Props {
  data: TailscaleData
  counts: DeviceCounts
  now: number
  control: Control
}

export function OverviewPage({ data, counts, now, control }: Props) {
  const { t } = useTranslation()
  const language = useLanguage()
  const state = tailscaleState(data)
  const self = data.self
  const v4 = self && ipv4(self)
  const v6 = self && ipv6(self)
  const connected = state === 'connected'
  const days = daysUntil(self?.keyExpiry, now)
  const routes = advertisedRoutes(data)
  const exit = exitNodeInUse(data)

  return (
    <div className="ts-scroll">
      <section className="ts-hero" aria-label={t('tailscale.overview.connection')}>
        <div className="ts-row nowrap">
          <p className="ts-state ts-grow">
            <span className={`status-dot ${stateTone(state, data.health)}`} aria-hidden="true" />
            {state === 'connected' && data.health.length > 0
              ? t('tailscale.state.connectedWarn', { count: data.health.length })
              : t(`tailscale.state.${state}`)}
          </p>
          {(control.busy === 'connect' || control.busy === 'disconnect' || control.busy === 'logout') && (
            <span className="ts-spinner" role="status" aria-label={t('tailscale.control.working')} />
          )}
          {state === 'needsLogin' ? (
            <button type="button" className="addon-button primary" disabled={control.disabled} onClick={control.connect}>
              {t('tailscale.control.login')}
            </button>
          ) : (
            <Switch
              checked={state !== 'stopped'}
              onChange={(on) => (on ? control.connect() : control.disconnect())}
              label={t('tailscale.control.switch')}
              disabled={control.disabled}
            />
          )}
        </div>
        {self && (
          <div className="ts-row">
            <span className="ts-name">{self.name}</span>
            {self.dnsName && (
              <>
                <span className="ts-sub ts-mono">{self.dnsName}</span>
                <CopyButton text={self.dnsName} label={t('tailscale.copy.dns')} />
              </>
            )}
          </div>
        )}
        {state === 'needsLogin' && <p className="ts-sub">{t('tailscale.control.loginHint')}</p>}
        {state === 'needsApproval' && <p className="ts-sub">{t('tailscale.control.approvalHint')}</p>}
        {control.block && <p className="ts-sub">{t(control.block)}</p>}
      </section>

      {data.health.length > 0 && (
        <ul className="ts-health" aria-label={t('tailscale.overview.health')}>
          {data.health.map((h) => (
            <li key={h}>{h}</li>
          ))}
        </ul>
      )}

      {forwardingOff(data) && (
        <p className="addon-banner notice" role="status">
          {t('tailscale.overview.forwardingOff')}
        </p>
      )}

      <div className={connected ? 'ts-grid' : 'ts-grid dim'}>
        <section className="ts-card" aria-labelledby="ts-addresses">
          <h3 id="ts-addresses" className="ts-card-title">
            {t('tailscale.overview.addresses')}
          </h3>
          <dl className="ts-kv">
            <dt>{t('tailscale.ipv4')}</dt>
            <dd>
              {v4 ? (
                <>
                  <span className="ts-mono">{v4}</span>
                  <CopyButton text={v4} label={t('tailscale.copy.ipv4')} />
                </>
              ) : (
                <span className="ts-sub">{t('tailscale.none')}</span>
              )}
            </dd>
            <dt>{t('tailscale.ipv6')}</dt>
            <dd>
              {v6 ? (
                <>
                  <span className="ts-mono">{v6}</span>
                  <CopyButton text={v6} label={t('tailscale.copy.ipv6')} />
                </>
              ) : (
                <span className="ts-sub">{t('tailscale.none')}</span>
              )}
            </dd>
            {self?.owner && (
              <>
                <dt>{t('tailscale.overview.owner')}</dt>
                <dd className="ts-ellipsis">{self.owner}</dd>
              </>
            )}
            {self?.tags && self.tags.length > 0 && (
              <>
                <dt>{t('tailscale.overview.tags')}</dt>
                <dd className="ts-mono">{self.tags.join(', ')}</dd>
              </>
            )}
          </dl>
        </section>

        <section className="ts-card" aria-labelledby="ts-this-device">
          <h3 id="ts-this-device" className="ts-card-title">
            {t('tailscale.overview.thisDevice')}
          </h3>
          <dl className="ts-kv">
            <dt>{t('tailscale.overview.version')}</dt>
            <dd>
              <span>{data.version}</span>
              {data.latestVersion && (
                <span className="badge accent">{t('tailscale.overview.updateAvailable', { version: data.latestVersion })}</span>
              )}
            </dd>
            <dt>{t('tailscale.overview.keyExpiry')}</dt>
            <dd>
              {!self?.keyExpiry ? (
                <span className="ts-sub">{t('tailscale.overview.keyNoExpiry')}</span>
              ) : (
                <>
                  <span>{formatDateTime(self.keyExpiry, language)}</span>
                  {days !== null && days < 0 && <span className="badge crit">{t('tailscale.expired')}</span>}
                  {days !== null && days >= 0 && (
                    <span className={days < KEY_EXPIRY_WARN_DAYS ? 'badge warn' : 'ts-sub'}>
                      {t('tailscale.overview.daysLeft', { count: days })}
                    </span>
                  )}
                </>
              )}
            </dd>
            {self?.os && (
              <>
                <dt>{t('tailscale.overview.os')}</dt>
                <dd>{self.os}</dd>
              </>
            )}
          </dl>
        </section>

        {data.prefs && (
          <section className="ts-card" aria-labelledby="ts-roles">
            <h3 id="ts-roles" className="ts-card-title">
              {t('tailscale.overview.roles')}
            </h3>
            <dl className="ts-kv">
              <dt>{t('tailscale.overview.subnetRoutes')}</dt>
              <dd>
                {routes.length === 0 && <span className="ts-sub">{t('tailscale.none')}</span>}
                {routes.map((r) => (
                  <span key={r.route} className="ts-route">
                    <span className="ts-mono">{r.route}</span>
                    {data.tailnet && (
                      <span className={r.approved ? 'badge ok' : 'badge warn'}>
                        {t(r.approved ? 'tailscale.approved' : 'tailscale.pending')}
                      </span>
                    )}
                  </span>
                ))}
              </dd>
              <dt>{t('tailscale.overview.exitOffer')}</dt>
              <dd>
                {data.prefs.advertiseExitNode ? (
                  <>
                    <span>{t('tailscale.on')}</span>
                    {data.tailnet && (
                      <span className={data.exitNodeApproved ? 'badge ok' : 'badge warn'}>
                        {t(data.exitNodeApproved ? 'tailscale.approved' : 'tailscale.pending')}
                      </span>
                    )}
                  </>
                ) : (
                  <span className="ts-sub">{t('tailscale.off')}</span>
                )}
              </dd>
              <dt>{t('tailscale.overview.exitUse')}</dt>
              <dd>{exit ? <span>{exit.name}</span> : <span className="ts-sub">{t('tailscale.notUsed')}</span>}</dd>
            </dl>
          </section>
        )}

        <section className="ts-card" aria-labelledby="ts-device-counts">
          <h3 id="ts-device-counts" className="ts-card-title">
            {t('tailscale.overview.devices')}
          </h3>
          {counts.total === 0 ? (
            <p className="ts-sub">{t('tailscale.overview.devicesHidden')}</p>
          ) : (
            <div className="ts-stats">
              <div>
                <div className="ts-big">
                  {counts.online}
                  <span className="ts-sub"> / {counts.total}</span>
                </div>
                <div className="ts-sub">{t('tailscale.overview.online')}</div>
              </div>
              <div>
                <div className="ts-big">{counts.direct}</div>
                <div className="ts-sub">{t('tailscale.overview.direct')}</div>
              </div>
              <div>
                <div className="ts-big">{counts.relay}</div>
                <div className="ts-sub">{t('tailscale.overview.relay')}</div>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
