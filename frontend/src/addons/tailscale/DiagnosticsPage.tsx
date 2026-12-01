// 진단 페이지: 기기까지 핑(경로·지연), DNS 상태, Serve·Funnel로 공유 중인 서비스, tailnet lock. 네트워크 검사(netcheck)는
// maru 유닛에 AF_NETLINK가 없어 넣지 않았다.
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError, runAddonQuery } from '../../api/client'
import type { TailscaleData, TailscalePingResult } from '../../api/types.gen'
import { useLanguage } from '../../i18n'
import { actionErrorKey } from '../common/actionErrors'
import type { ActionErrorCode } from '../common/actionState'
import { isPingResult, pingOutcome, pingTargets, tailscaleState } from './tailscale'

interface Props {
  data: TailscaleData
  // target은 기기 표에서 고른 핑 대상 주소다. 고르면 창이 바꾼다.
  target: string | null
  onTarget: (address: string) => void
}

type PingState =
  | { kind: 'idle' }
  | { kind: 'running'; address: string }
  | { kind: 'done'; address: string; result: TailscalePingResult }
  | { kind: 'error'; address: string; code: ActionErrorCode }

export function DiagnosticsPage({ data, target, onTarget }: Props) {
  const { t } = useTranslation()
  const connected = tailscaleState(data) === 'connected'
  const targets = pingTargets(data)
  const selected = targets.find((x) => x.address === target)?.address ?? targets[0]?.address ?? ''
  const [ping, setPing] = useState<PingState>({ kind: 'idle' })
  // 창을 닫거나 페이지를 떠나면 기다리던 핑의 결과를 버린다.
  const abortRef = useRef<AbortController | null>(null)
  useEffect(() => () => abortRef.current?.abort(), [])

  const send = async () => {
    if (!selected) return
    abortRef.current?.abort()
    const ctl = new AbortController()
    abortRef.current = ctl
    setPing({ kind: 'running', address: selected })
    try {
      const result = await runAddonQuery('tailscale', 'ping', selected, isPingResult, { signal: ctl.signal })
      if (!ctl.signal.aborted) setPing({ kind: 'done', address: selected, result })
    } catch (err) {
      if (ctl.signal.aborted) return
      setPing({ kind: 'error', address: selected, code: err instanceof ApiError && err.code ? err.code : 'unknown' })
    }
  }

  const dns = data.dns
  const serve = data.serve
  const funnel = serve?.entries.some((e) => e.funnel) ?? false

  return (
    <div className="ts-scroll">
      <div className="ts-grid">
        <section className="ts-card" aria-labelledby="ts-ping">
          <h3 id="ts-ping" className="ts-card-title strong">
            {t('tailscale.diag.ping')}
          </h3>
          {!connected || targets.length === 0 ? (
            <p className="ts-sub">{t('tailscale.diag.noTargets')}</p>
          ) : (
            <>
              <div className="ts-row nowrap">
                <select
                  className="settings-select ts-grow"
                  aria-label={t('tailscale.diag.target')}
                  value={selected}
                  disabled={ping.kind === 'running'}
                  onChange={(e) => onTarget(e.target.value)}
                >
                  {targets.map((x) => (
                    <option key={x.address} value={x.address}>
                      {`${x.device.name} · ${x.address}`}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="addon-button primary"
                  disabled={ping.kind === 'running'}
                  onClick={() => void send()}
                >
                  {ping.kind === 'running' ? t('tailscale.diag.sending') : t('tailscale.diag.send')}
                </button>
              </div>
              <PingOutput ping={ping} />
            </>
          )}
        </section>

        <section className="ts-card" aria-labelledby="ts-dns">
          <h3 id="ts-dns" className="ts-card-title strong">
            {t('tailscale.diag.dns')}
          </h3>
          {!dns ? (
            <p className="ts-sub">{t('tailscale.none')}</p>
          ) : (
            <dl className="ts-kv">
              <dt>{t('tailscale.diag.magicDns')}</dt>
              <dd>
                <span className={`status-dot ${dns.magicDns ? 'ok' : 'idle'}`} aria-hidden="true" />
                {t(dns.magicDns ? 'tailscale.on' : 'tailscale.off')}
              </dd>
              {data.tailnet && dns.magicDns && (
                <>
                  <dt>{t('tailscale.diag.suffix')}</dt>
                  <dd className="ts-mono">{data.tailnet.magicDnsSuffix}</dd>
                </>
              )}
              <dt>{t('tailscale.diag.resolvers')}</dt>
              <dd className="ts-mono">{listOrNone(dns.resolvers, t('tailscale.none'))}</dd>
              <dt>{t('tailscale.diag.searchDomains')}</dt>
              <dd className="ts-mono">{listOrNone(dns.searchDomains, t('tailscale.none'))}</dd>
              <dt>{t('tailscale.diag.splitDns')}</dt>
              <dd className="ts-col">
                {dns.splitDns.length === 0 && <span className="ts-sub">{t('tailscale.none')}</span>}
                {dns.splitDns.map((s) => (
                  <span key={s.domain} className="ts-mono">
                    {`${s.domain} → ${s.resolvers.join(', ')}`}
                  </span>
                ))}
              </dd>
              <dt>{t('tailscale.diag.systemNameservers')}</dt>
              <dd className="ts-mono">{listOrNone(dns.systemNameservers, t('tailscale.none'))}</dd>
            </dl>
          )}
        </section>

        <section className="ts-card" aria-labelledby="ts-sharing">
          <h3 id="ts-sharing" className="ts-card-title strong">
            {t('tailscale.diag.sharing')}
          </h3>
          {funnel && (
            <p className="addon-banner notice" role="status">
              {t('tailscale.diag.funnelWarning')}
            </p>
          )}
          {!serve || serve.entries.length === 0 ? (
            <p className="ts-sub">{t('tailscale.diag.sharingNone')}</p>
          ) : (
            <ul className="ts-plain-list">
              {serve.entries.map((e) => (
                <li key={`${e.protocol}-${e.port}`}>
                  <span className="ts-mono">{`${e.protocol.toUpperCase()} ${e.port}`}</span>
                  {e.funnel && <span className="badge warn">{t('tailscale.diag.funnel')}</span>}
                </li>
              ))}
            </ul>
          )}
          <p className="ts-sub">{t('tailscale.diag.sharingHint')}</p>
        </section>

        {data.lock && (
          <section className="ts-card" aria-labelledby="ts-lock">
            <h3 id="ts-lock" className="ts-card-title strong">
              {t('tailscale.diag.lock')}
            </h3>
            <p className="ts-row">
              <span className={`status-dot ${data.lock.enabled ? 'ok' : 'idle'}`} aria-hidden="true" />
              {t(data.lock.enabled ? 'tailscale.on' : 'tailscale.off')}
            </p>
          </section>
        )}
      </div>
    </div>
  )
}

function listOrNone(list: readonly string[], none: string): string {
  return list.length > 0 ? list.join(', ') : none
}

function PingOutput({ ping }: { ping: PingState }) {
  const { t } = useTranslation()
  const language = useLanguage()
  if (ping.kind === 'idle') return null
  if (ping.kind === 'running') {
    return (
      <p className="ts-sub" role="status">
        {t('tailscale.diag.waiting', { address: ping.address })}
      </p>
    )
  }
  if (ping.kind === 'error') {
    return (
      <p className="row-error" role="alert">
        {t(actionErrorKey(ping.code))}
      </p>
    )
  }
  const { result } = ping
  const outcome = pingOutcome(result)
  const ms = new Intl.NumberFormat(language, { style: 'unit', unit: 'millisecond', maximumFractionDigits: 1 })
  return (
    <div className="ts-ping" role="status">
      <ol className="ts-plain-list">
        {result.replies.map((r, i) => (
          <li key={i}>
            <span className="ts-grow">
              {r.path === 'direct'
                ? t('tailscale.diag.path.direct', { via: r.via })
                : r.path === 'derp'
                  ? t('tailscale.diag.path.derp', { via: r.via })
                  : t('tailscale.diag.path.peerRelay', { via: r.via })}
            </span>
            <span className="ts-num">{ms.format(r.latencyMs)}</span>
          </li>
        ))}
      </ol>
      {result.timedOut > 0 && <p className="ts-sub">{t('tailscale.diag.timedOut', { count: result.timedOut })}</p>}
      <p className={outcome === 'direct' ? 'level-ok' : outcome === 'relay' ? '' : 'level-warn'}>
        {t(`tailscale.diag.result.${outcome}`)}
      </p>
    </div>
  )
}
