// 볼륨 보기의 목록 폴러와 삭제 조작 상태.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ApiError } from '../../api/client'
import type { ComposeVolume, ComposeVolumesResponse } from '../../api/types.gen'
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
import { type PolledData, usePolledData } from '../common/usePolledData'
import { rejectedDetail } from './api'
import { fetchVolumes, removeVolume } from './volumesApi'

// 목록은 OMV가 부를 때마다 docker volume ls와 모든 컨테이너의 docker inspect를 실행해 만든다(크기만 OMV가 캐시한다).
// 조작·새로 고침은 캐시를 비우고 바로 다시 받는다.
export const VOLUMES_POLL_INTERVAL_MS = 15_000
// docker system df가 오래 걸릴 수 있으므로 기본보다 길게 기다린다.
const FETCH_TIMEOUT_MS = 30_000

const volumesPoll = createSharedPoll({
  fetch: (signal, refresh) => fetchVolumes(signal, refresh),
  timeoutMs: FETCH_TIMEOUT_MS,
})

export function useVolumeList(active: boolean): PolledData<ComposeVolumesResponse> {
  return usePolledData(volumesPoll, active, VOLUMES_POLL_INTERVAL_MS)
}

export interface VolumeOps {
  state: ActionState
  // details는 볼륨 이름 → 마지막 삭제를 docker가 거절했을 때의 docker 출력이다. 다시 지우거나 실패 표시를 닫으면 지운다.
  details: Readonly<Record<string, string>>
  // running은 보낸 요청을 기다리는 중인지다(여럿을 고르면 하나씩 차례로 보낸다).
  running: boolean
  // remove는 고른 볼륨을 차례로 지운다. 모두 끝나면 onDone을 한 번 부른다.
  remove: (names: readonly string[]) => void
  dismiss: (name: string) => void
  // settle은 새 목록을 받았을 때 부른다. 목록에서 사라진 볼륨의 진행 표시를 푼다.
  settle: (list: readonly ComposeVolume[]) => void
}

function errorCode(err: unknown): ActionErrorCode {
  return err instanceof ApiError && err.code ? err.code : 'unknown'
}

// useVolumeOps는 볼륨 삭제의 행별 상태(진행 중, 결과 기다림, 실패)와 실행이다(컨테이너 보기의 useContainerOps와 같다).
// 여럿을 고르면 하나씩 차례로 보내고, 끝나면 목록을 한 번만 다시 받는다. 창을 닫으면 아직 보내지 않은 볼륨은 보내지 않는다.
export function useVolumeOps(onDone: () => void): VolumeOps {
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
  const [details, setDetails] = useState<Readonly<Record<string, string>>>({})

  const update = useCallback((fn: (s: ActionState) => ActionState) => {
    stateRef.current = fn(stateRef.current)
    setState(stateRef.current)
  }, [])
  // setDetail은 name의 docker 출력을 바꾼다. detail이 없으면 지운다.
  const setDetail = useCallback((name: string, detail: string | undefined) => {
    setDetails((d) => {
      if (detail === undefined && !(name in d)) return d
      const next = { ...d }
      if (detail === undefined) delete next[name]
      else next[name] = detail
      return next
    })
  }, [])

  const remove = useCallback(
    (names: readonly string[]) => {
      if (runningRef.current || names.length === 0) return
      runningRef.current = true
      setRunning(true)
      void (async () => {
        try {
          for (const name of names) {
            if (!mounted.current) return
            update((s) => start(s, name, 'volume-remove'))
            setDetail(name, undefined)
            try {
              await removeVolume(name)
              update((s) => finish(s, name, null, Date.now()))
            } catch (err) {
              update((s) => finish(s, name, errorCode(err), Date.now()))
              setDetail(name, rejectedDetail(err))
            }
          }
        } finally {
          runningRef.current = false
          if (mounted.current) {
            setRunning(false)
            onDoneRef.current()
          }
        }
      })()
    },
    [update, setDetail],
  )

  return {
    state,
    details,
    running,
    remove,
    dismiss: useCallback(
      (name: string) => {
        update((s) => dismiss(s, name))
        setDetail(name, undefined)
      },
      [update, setDetail],
    ),
    settle: useCallback(
      (list: readonly ComposeVolume[]) =>
        update((s) => settle(s, Date.now(), (target) => !list.some((v) => v.name === target))),
      [update],
    ),
  }
}
