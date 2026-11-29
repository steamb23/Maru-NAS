// 컨테이너 관리자의 프로젝트 목록 폴러와 한 번 받는 데이터(compose 파일, 전역 환경 변수)의 훅.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ComposeProjectsResponse } from '../../api/types.gen'
import { DEFAULT_TIMEOUT_MS, createSharedPoll } from '../common/sharedPoll'
import { type PolledData, usePolledData } from '../common/usePolledData'
import { fetchProjects } from './api'

// 프로젝트 목록(Compose.getFileList)은 OMV가 docker 명령을 여러 번 실행해 만들므로 10초마다 본다. 백엔드도 세션
// 사이에 5초 함께 쓴다. 명령 작업이 끝나면 창이 바로 다시 받는다.
export const PROJECTS_POLL_INTERVAL_MS = 10_000

const projectsPoll = createSharedPoll({
  fetch: (signal, refresh) => fetchProjects(signal, refresh),
  timeoutMs: DEFAULT_TIMEOUT_MS,
})

export function useProjects(active: boolean): PolledData<ComposeProjectsResponse> {
  return usePolledData(projectsPoll, active, PROJECTS_POLL_INTERVAL_MS)
}

// Load는 한 번 받는 데이터의 상태다. key(요청)가 지금 것과 다르면 받는 중으로 본다.
export type Load<T> = { key: string } & ({ status: 'loading' } | { status: 'ready'; data: T } | { status: 'error'; err: unknown })

export interface Loaded<T> {
  state: Load<T>
  // reload는 다시 받는다(실패한 뒤, 저장한 뒤 OMV가 바꾼 내용을 보려고).
  reload: () => void
}

// useLoad는 key마다 한 번 받는다. 화면을 떠나면(언마운트) 요청을 끊는다.
export function useLoad<T>(key: string, load: (signal: AbortSignal) => Promise<T>): Loaded<T> {
  const [attempt, setAttempt] = useState(0)
  const full = `${key}\0${attempt}`
  const [result, setResult] = useState<Load<T>>({ key: '', status: 'loading' })
  // load는 부르는 쪽이 그릴 때마다 새로 만들 수 있으므로 key로만 다시 받는다.
  const loader = useRef(load)
  useLayoutEffect(() => {
    loader.current = load
  })
  useEffect(() => {
    const ctl = new AbortController()
    loader.current(ctl.signal).then(
      (data) => setResult({ key: full, status: 'ready', data }),
      (err: unknown) => {
        if (!ctl.signal.aborted) setResult({ key: full, status: 'error', err })
      },
    )
    return () => ctl.abort()
  }, [full])
  const reload = useCallback(() => setAttempt((n) => n + 1), [])
  return { state: result.key === full ? result : { key: full, status: 'loading' }, reload }
}
