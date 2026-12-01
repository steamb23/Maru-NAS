import { useEffect, useState } from 'react'
import { fetchAddon } from '../../api/client'
import type { TailscaleData } from '../../api/types.gen'
import { DEFAULT_TIMEOUT_MS, createSharedPoll } from '../common/sharedPoll'
import { type PolledData, usePolledData } from '../common/usePolledData'
import { isTailscaleData } from './tailscale'

// 위젯은 status만(30초), 창은 설정·DNS·serve·호스트 정보까지(?detail=1, 5초) 받는다. 백엔드가 CLI 결과를 3초 동안
// 세션 사이에 함께 쓴다.
export const TAILSCALE_WINDOW_POLL_MS = 5_000
export const TAILSCALE_WIDGET_POLL_MS = 30_000

const basicPoll = createSharedPoll({
  fetch: (signal, refresh) => fetchAddon('tailscale', isTailscaleData, { signal, refresh }),
  timeoutMs: DEFAULT_TIMEOUT_MS,
})

const detailPoll = createSharedPoll({
  fetch: (signal, refresh) => fetchAddon('tailscale', isTailscaleData, { signal, refresh, query: { detail: '1' } }),
  timeoutMs: DEFAULT_TIMEOUT_MS,
})

export function useTailscaleStatus(active: boolean): PolledData<TailscaleData> {
  return usePolledData(basicPoll, active, TAILSCALE_WIDGET_POLL_MS)
}

export function useTailscaleDetail(active: boolean): PolledData<TailscaleData> {
  return usePolledData(detailPoll, active, TAILSCALE_WINDOW_POLL_MS)
}

// useMinuteNow는 active인 동안 1분마다 지금 시각(ms)을 다시 준다(키 만료까지 남은 날, 마지막으로 보인 때).
export function useMinuteNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [active])
  return now
}
