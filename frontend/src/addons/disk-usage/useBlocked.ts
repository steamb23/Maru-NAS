// 고른 항목을 다룰 수 있는지 확인한다.
import type { ParseKeys } from 'i18next'
import { useEffect, useState } from 'react'
import { type OpItem, blockedReason } from './fileOps'

// CHECK_DELAY_MS는 고른 뒤 권한을 묻기까지 기다리는 시간이다(화살표로 빨리 지나갈 때 줄마다 묻지 않게).
const CHECK_DELAY_MS = 200

interface Blocked {
  key: string
  reason: ParseKeys | null
}

// useBlocked는 고른 항목을 다룰 수 없는 이유다. fixed가 있으면 묻지 않고 그것을 쓴다. 확인하는 동안은 undefined다.
export function useBlocked(items: readonly OpItem[], fixed: ParseKeys | null): ParseKeys | null | undefined {
  const key = items.map((i) => i.path).join('\n')
  const [state, setState] = useState<Blocked>({ key: '', reason: null })
  useEffect(() => {
    if (key === '' || fixed) return
    const ctl = new AbortController()
    const timer = window.setTimeout(() => {
      void blockedReason(items, ctl.signal).then((reason) => {
        if (!ctl.signal.aborted) setState({ key, reason })
      })
    }, CHECK_DELAY_MS)
    return () => {
      window.clearTimeout(timer)
      ctl.abort()
    }
    // items는 key가 같으면 같은 항목이다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, fixed])
  if (fixed) return fixed
  return state.key === key ? state.reason : undefined
}

// CLOSED는 파일 탐색기로도 열 수 없는 이유다. 나머지(쓸 수 없는 폴더, 공유 폴더 자신)는 볼 수는 있다.
const CLOSED: readonly ParseKeys[] = ['diskUsage.blocked.outside', 'diskUsage.blocked.system', 'diskUsage.blocked.badName', 'diskUsage.blocked.gone']

// canOpen은 파일 탐색기로 열 수 있는지다.
export const canOpen = (reason: ParseKeys | null | undefined): boolean => !reason || !CLOSED.includes(reason)
