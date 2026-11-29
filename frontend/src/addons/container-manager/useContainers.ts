// 컨테이너 보기의 목록·CPU·메모리 폴러와 컨테이너 조작 상태.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ApiError } from '../../api/client'
import type { ComposeContainerInfo, ComposeContainerStatsResponse, ComposeContainersResponse } from '../../api/types.gen'
import {
  type ActionErrorCode,
  type ActionState,
  INITIAL_ACTION_STATE,
  dismiss,
  finish,
  settle,
  start,
} from '../common/actionState'
import { createSharedPoll } from '../common/sharedPoll'
import { usePageVisible } from '../common/usePageVisible'
import { type PolledData, usePolledData } from '../common/usePolledData'
import { fetchContainerStats, fetchContainers, fetchLiveStats, runContainerCommand } from './api'
import { type ContainerCommand, pickStats, reachedAfter } from './containers'

// 목록은 OMV가 docker container ls와 프로젝트마다 docker compose ps를 실행해 만들고, compose 설정의 캐시 시간(기본 60초)
// 동안 같은 값을 준다. 조작·새로 고침은 캐시를 비우고 바로 다시 받는다.
export const CONTAINERS_POLL_INTERVAL_MS = 10_000
// CPU·메모리(docker stats --no-stream)는 몇 초 걸리고 OMV가 같은 시간 캐시하므로 더 드물게 본다.
export const STATS_POLL_INTERVAL_MS = 20_000
// 실시간 갱신은 응답을 받고 이만큼 쉰 뒤 다시 묻는다. 요청 하나가 docker stats(2초 남짓)를 기다리므로 값은 5초쯤마다 바뀐다.
export const LIVE_STATS_INTERVAL_MS = 3_000
// 프로젝트가 많으면 docker compose ps가 오래 걸리므로 기본보다 길게 기다린다.
const FETCH_TIMEOUT_MS = 30_000

const containersPoll = createSharedPoll({
  fetch: (signal, refresh) => fetchContainers(signal, refresh),
  timeoutMs: FETCH_TIMEOUT_MS,
})

const statsPoll = createSharedPoll({
  fetch: (signal, refresh) => fetchContainerStats(signal, refresh),
  timeoutMs: FETCH_TIMEOUT_MS,
})

const liveStatsPoll = createSharedPoll({
  fetch: (signal) => fetchLiveStats(signal),
  timeoutMs: FETCH_TIMEOUT_MS,
})

export function useContainerList(active: boolean): PolledData<ComposeContainersResponse> {
  return usePolledData(containersPoll, active, CONTAINERS_POLL_INTERVAL_MS)
}

// useContainerStats는 CPU·메모리다. live면 OMV 캐시를 거치지 않는 실시간 값을 짧은 주기로 받고(탭이 보이는 동안만),
// 아니면 OMV가 캐시한 값을 드물게 받는다. 둘 중 하나만 요청한다.
export function useContainerStats(active: boolean, live: boolean): PolledData<ComposeContainerStatsResponse> {
  const visible = usePageVisible()
  const cached = usePolledData(statsPoll, active && !live, STATS_POLL_INTERVAL_MS)
  const fresh = usePolledData(liveStatsPoll, active && live && visible, LIVE_STATS_INTERVAL_MS)
  return pickStats(live, cached, fresh)
}

export interface ContainerOps {
  state: ActionState
  // running은 보낸 요청을 기다리는 중인지다(여럿을 고른 조작은 하나씩 차례로 보낸다).
  running: boolean
  // run은 고른 컨테이너에 조작을 차례로 실행한다. 모두 끝나면 onDone을 한 번 부른다.
  run: (cmd: ContainerCommand, names: readonly string[]) => void
  dismiss: (name: string) => void
  // settle은 새 목록을 받았을 때 부른다. 결과 상태가 보이는 행의 진행 표시를 푼다.
  settle: (list: readonly ComposeContainerInfo[]) => void
}

function errorCode(err: unknown): ActionErrorCode {
  return err instanceof ApiError && err.code ? err.code : 'unknown'
}

// useContainerOps는 컨테이너 조작의 행별 상태(진행 중, 결과 기다림, 실패)와 실행이다. 여럿을 고르면 하나씩 차례로
// 보내고(동시에 보내면 OMV가 docker 명령을 한꺼번에 띄운다), 끝나면 목록을 한 번만 다시 받는다. 창을 닫으면 아직 보내지
// 않은 컨테이너는 보내지 않는다(보낸 명령은 서버가 끝까지 기다린다).
export function useContainerOps(onDone: () => void): ContainerOps {
  const [state, setState] = useState<ActionState>(INITIAL_ACTION_STATE)
  const stateRef = useRef(state)
  const onDoneRef = useRef(onDone)
  useLayoutEffect(() => {
    onDoneRef.current = onDone
  })
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const [running, setRunning] = useState(false)
  const runningRef = useRef(false)

  const update = useCallback((fn: (s: ActionState) => ActionState) => {
    stateRef.current = fn(stateRef.current)
    setState(stateRef.current)
  }, [])

  const run = useCallback(
    (cmd: ContainerCommand, names: readonly string[]) => {
      if (runningRef.current || names.length === 0) return
      runningRef.current = true
      setRunning(true)
      void (async () => {
        try {
          for (const name of names) {
            if (!mounted.current) return
            update((s) => start(s, name, cmd))
            try {
              await runContainerCommand(cmd, name)
              update((s) => finish(s, name, null, Date.now()))
            } catch (err) {
              update((s) => finish(s, name, errorCode(err), Date.now()))
            }
          }
        } finally {
          runningRef.current = false
          if (mounted.current) {
            setRunning(false)
            // 실패해도 상태가 바뀌었을 수 있다(일부 진행, 시간 초과).
            onDoneRef.current()
          }
        }
      })()
    },
    [update],
  )

  return {
    state,
    running,
    run,
    dismiss: useCallback((name: string) => update((s) => dismiss(s, name)), [update]),
    settle: useCallback(
      (list: readonly ComposeContainerInfo[]) =>
        update((s) =>
          settle(s, Date.now(), (target, action) =>
            reachedAfter(
              action as ContainerCommand,
              list.find((c) => c.name === target),
            ),
          ),
        ),
      [update],
    ),
  }
}
