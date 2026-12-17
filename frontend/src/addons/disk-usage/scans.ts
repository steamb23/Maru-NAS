// 스캔 시작. 전체 스캔은 권한 상승 정책의 단계를 거친 세션에서 권한 상승까지 해야 시작할 수 있다. 빠진 단계마다 해당
// 대화상자를 띄우고 같은 요청을 다시 보낸다.
import { ApiError } from '../../api/client'
import { startDiskUsageScan } from '../../api/diskUsage'
import type { DiskUsageScan, DiskUsageScanRequest } from '../../api/types.gen'
import { requestStepUp } from '../../security/stepUpDialog'
import type { DialogScope } from '../../shell/dialogs'
import { requestElevation } from '../../shell/elevationDialog'

// MAX_STEPS는 보안 확인과 권한 상승을 거쳐 다시 보내는 횟수다.
const MAX_STEPS = 3

// startScan은 스캔을 시작한다. 확인이나 상승을 취소하면 null이다.
export async function startScan(scope: DialogScope, req: DiskUsageScanRequest): Promise<DiskUsageScan | null> {
  for (let step = 0; ; step++) {
    try {
      return await startDiskUsageScan(req)
    } catch (err) {
      if (!(err instanceof ApiError) || step >= MAX_STEPS) throw err
      if (err.code === 'security_required') {
        if (!(await requestStepUp(scope, { level: err.required, target: 'elevation' }))) return null
      } else if (err.code === 'elevation_required') {
        if (!(await requestElevation(scope))) return null
      } else throw err
    }
  }
}
