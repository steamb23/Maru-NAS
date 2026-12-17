import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import type { DiskUsageTarget } from '../../api/types.gen'
import { NAMED_TARGETS } from './model'

// useTargetName은 대상의 이름을 준다. 시스템 디스크와 홈은 화면 문구로 보인다.
export function useTargetName(): (t: Pick<DiskUsageTarget, 'kind' | 'name'>) => string {
  const { t } = useTranslation()
  return useCallback(
    (x) => {
      const key = NAMED_TARGETS[x.kind]
      return key ? t(key) : x.name
    },
    [t],
  )
}
