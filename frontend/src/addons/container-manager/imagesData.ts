// 이미지 보기의 목록 받기. 먼저 docker의 로컬 목록(fetchLocalImages)을 받아 바로 보이고, 이어서 목록 요청(fetchImages)으로
// 업데이트 여부를 채운다. 서버는 OMV가 레지스트리를 확인하는 동안 지금 목록과 loading을 주므로, 받는 동안은 목록 요청만 짧게,
// 아니면 둘 다 드물게 다시 묻는다. 주기가 응답에 따라 바뀌므로 공유 폴러(sharedPoll) 대신 이 보기만의 반복을 쓴다(주기를 바꿀 때 폴러를
// 다시 붙이면 받은 값과 진행 중인 새로 고침을 버린다).
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ComposeImagesResponse } from '../../api/types.gen'
import type { ConnectionStatus } from '../common/usePolledData'
import { withoutLoading } from './images'
import { fetchImages, fetchLocalImages } from './imagesApi'

// 받는 중이면 이만큼 뒤에 다시 묻는다(서버가 한 요청을 5초까지 붙잡는다).
export const IMAGES_LOADING_POLL_MS = 2_000
// 받은 목록은 서버가 함께 쓰고 조작 뒤에 다시 받으므로 드물게 본다.
export const IMAGES_IDLE_POLL_MS = 60_000
// Docker가 돌지 않아 목록이 비었으면 다시 돌기 시작한 것을 곧 보이게 네트워크·볼륨 보기처럼 묻는다.
export const IMAGES_STOPPED_POLL_MS = 15_000
// 요청이 실패하면 이만큼 뒤에 다시 묻는다. 서버는 받기가 실패한 뒤 이보다 짧은 동안(imageRetryAfter) 같은 오류를 주므로
// 이 요청이 다시 받기를 시작한다.
const RETRY_MS = 10_000
const LOCAL_TIMEOUT_MS = 35_000
const FETCH_TIMEOUT_MS = 20_000
const REFRESH_TIMEOUT_MS = 60_000

export interface ImageList {
  data: ComposeImagesResponse | null
  status: ConnectionStatus
  // refreshing은 새로 고침 요청이 진행 중인지다.
  refreshing: boolean
  // refresh는 로컬 목록을 다시 받고, 확인한 지 얼마 안 됐거나 방금 실패했어도 업데이트를 다시 확인한다(OMV 캐시는 부르는 쪽이
  // 먼저 비운다).
  refresh: () => void
  // reload는 지금 바로 한 번 묻는다(조작·작업 뒤). 업데이트는 서버가 필요할 때만(새로 받은 이미지 등) 다시 확인한다.
  reload: () => void
}

// useImageList는 active인 동안 이미지 목록을 받는다. 로컬 목록을 받을 수 없으면 처음 붙을 때 새로 고침으로 받는다(창을 닫은
// 동안 끝난 받기 작업의 결과가 보이게).
export function useImageList(active: boolean): ImageList {
  const [data, setData] = useState<ComposeImagesResponse | null>(null)
  const [status, setStatus] = useState<ConnectionStatus>('loading')
  const [refreshing, setRefreshing] = useState(false)
  // kick이 바뀌면 반복을 처음부터 다시 돌린다. refreshNext면 그 첫 요청이 새로 고침이다.
  const [kick, setKick] = useState(0)
  const refreshNext = useRef(false)
  const firstLoad = useRef(true)

  useEffect(() => {
    if (!active) return
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let ctrl: AbortController | null = null
    // pendingRefresh는 끝나지 않은 새로 고침 요청이 있는지다. 반복을 다시 돌리면(조작 뒤 reload, active가 꺼짐) 그 요청을
    // 끊으므로 다음 반복의 첫 요청이 새로 고침을 이어받는다(refreshing이 풀리게).
    let pendingRefresh = false
    // withLocal이면 이번에 로컬 목록부터 받는다. 업데이트를 확인하는 동안의 짧은 주기에는 받지 않는다.
    let withLocal = true
    const request = async (run: (signal: AbortSignal) => Promise<ComposeImagesResponse>, ms: number) => {
      const c = new AbortController()
      ctrl = c
      const limit = setTimeout(() => c.abort(new Error('request timed out')), ms)
      try {
        return await run(c.signal)
      } finally {
        clearTimeout(limit)
      }
    }
    const tick = async () => {
      let refresh = refreshNext.current
      refreshNext.current = false
      pendingRefresh = refresh
      let next = RETRY_MS
      try {
        if (withLocal) {
          // 실패해도 목록 요청이 이어서 목록을 받거나 같은 이유로 실패한다.
          const local = await request(fetchLocalImages, LOCAL_TIMEOUT_MS).catch(() => null)
          if (stopped) return
          if (local?.local) {
            setData(local)
            setStatus('ok')
          } else if (firstLoad.current) {
            refresh = true
          }
        }
        withLocal = true
        const res = await request((signal) => fetchImages(signal, refresh), refresh ? REFRESH_TIMEOUT_MS : FETCH_TIMEOUT_MS)
        if (stopped) return
        firstLoad.current = false
        withLocal = !res.loading
        setData(res)
        setStatus('ok')
        next = res.loading ? IMAGES_LOADING_POLL_MS : res.runtimeStopped ? IMAGES_STOPPED_POLL_MS : IMAGES_IDLE_POLL_MS
      } catch {
        if (stopped) return
        setData(withoutLoading)
        setStatus('disconnected')
      } finally {
        if (pendingRefresh && !stopped) {
          pendingRefresh = false
          setRefreshing(false)
        }
      }
      if (!stopped) timer = setTimeout(() => void tick(), next)
    }
    void tick()
    return () => {
      stopped = true
      clearTimeout(timer)
      ctrl?.abort()
      if (pendingRefresh) refreshNext.current = true
    }
  }, [active, kick])

  const refresh = useCallback(() => {
    refreshNext.current = true
    setRefreshing(true)
    setKick((k) => k + 1)
  }, [])
  const reload = useCallback(() => setKick((k) => k + 1), [])
  return { data, status, refreshing, refresh, reload }
}

// useNow는 on인 동안 1초마다 바뀌는 현재 시각(ms)이다(받는 중 경과 시간).
export function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!on) return
    const timer = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(timer)
  }, [on])
  return now
}
