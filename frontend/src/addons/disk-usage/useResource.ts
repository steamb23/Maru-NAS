import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

export interface Resource<T> {
  // data는 지금 key의 값이다. 아직 받지 못했으면 직전 key의 값을 그대로 둔다(stale). 처음이면 null이다.
  data: T | null
  stale: boolean
  error: unknown
  reload: () => void
}

interface State<T> {
  key: string | null
  data: T | null
  // loaded는 data가 어느 요청의 값인지다.
  loaded: string | null
  error: unknown
}

// useResource는 key가 바뀔 때마다 load를 부른다. key가 null이면 부르지 않는다. 다른 조건으로 다시 받는 동안 이전 값을
// 남겨 표가 깜빡이지 않게 한다.
export function useResource<T>(key: string | null, load: (signal: AbortSignal) => Promise<T>): Resource<T> {
  const [state, setState] = useState<State<T>>({ key: null, data: null, loaded: null, error: null })
  const [round, setRound] = useState(0)
  const loadRef = useRef(load)
  useLayoutEffect(() => {
    loadRef.current = load
  })
  useEffect(() => {
    if (key === null) return
    const ctl = new AbortController()
    loadRef.current(ctl.signal).then(
      (data) => {
        if (!ctl.signal.aborted) setState({ key, data, loaded: key, error: null })
      },
      (error: unknown) => {
        if (!ctl.signal.aborted) setState((s) => ({ ...s, key, error }))
      },
    )
    return () => ctl.abort()
  }, [key, round])
  const reload = useCallback(() => setRound((n) => n + 1), [])
  return { data: state.data, stale: state.loaded !== key, error: state.key === key ? state.error : null, reload }
}
