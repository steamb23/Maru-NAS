// 다시 시작 예약·취소 요청. 권한 도우미의 root 연산이므로 상승하지 않았으면 비밀번호를 묻고 한 번 더 보낸다.
// 전원 모달(PowerSchedule.tsx), 1분 전 카운트다운(ScheduleWarnings.tsx), 시스템 업데이트 창이 함께 쓴다.
import { cancelPowerSchedule, schedulePowerRestart } from '../api/client'
import type { HelperStatus, PowerScheduleResponse } from '../api/types.gen'
import { refreshNotifications } from '../notifications/useNotifications'
import type { DialogScope } from '../shell/dialogs'
import { withElevation } from '../shell/elevationDialog'

// scheduleRestart는 at(Unix ms)에 다시 시작하도록 예약하고 알림을 다시 받는다.
export async function scheduleRestart(
  scope: DialogScope,
  at: number,
  onElevated?: (helper: HelperStatus) => void,
): Promise<PowerScheduleResponse | null> {
  const res = await withElevation(scope, () => schedulePowerRestart(new Date(at).toISOString()), onElevated)
  if (res) refreshNotifications()
  return res
}

// cancelSchedule은 예약된 다시 시작·종료를 취소하고 알림을 다시 받는다.
export async function cancelSchedule(
  scope: DialogScope,
  onElevated?: (helper: HelperStatus) => void,
): Promise<PowerScheduleResponse | null> {
  const res = await withElevation(scope, cancelPowerSchedule, onElevated)
  if (res) refreshNotifications()
  return res
}
