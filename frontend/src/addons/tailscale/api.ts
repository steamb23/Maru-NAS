// Tailscale을 바꾸는 요청. 연결·연결 끊기·로그아웃·설정 적용은 권한 도우미의 root 연산이므로 상승하지 않았으면
// 비밀번호를 묻고 한 번 더 보낸다(withElevation). 묻기를 취소하면 null이다.
//
// 로그인 주소(authUrl)는 연 사람의 테일넷에 이 NAS가 붙는 값이다. 받은 컴포넌트의 상태에만 두고 저장·기록·알림에
// 넣지 않는다.
import type { ParseKeys } from 'i18next'
import { ApiError, runAddonAction, runAddonQuery } from '../../api/client'
import type { HelperStatus, TailscaleConnectResult, TailscaleSettings } from '../../api/types.gen'
import type { DialogScope } from '../../shell/dialogs'
import { withElevation } from '../../shell/elevationDialog'
import type { ActionErrorCode } from '../common/actionState'
import { isConnectResult } from './tailscale'

export type OnElevated = (helper: HelperStatus) => void

export function connect(scope: DialogScope, onElevated?: OnElevated): Promise<TailscaleConnectResult | null> {
  return withElevation(scope, () => runAddonQuery('tailscale', 'connect', '', isConnectResult), onElevated)
}

// disconnect·logout·applySettings는 끝까지 갔으면 true, 상승을 취소했으면 false다.
export async function disconnect(scope: DialogScope, onElevated?: OnElevated): Promise<boolean> {
  return (await withElevation(scope, () => run('disconnect'), onElevated)) === true
}

export async function logout(scope: DialogScope, onElevated?: OnElevated): Promise<boolean> {
  return (await withElevation(scope, () => run('logout'), onElevated)) === true
}

export async function applySettings(
  scope: DialogScope,
  diff: TailscaleSettings,
  onElevated?: OnElevated,
): Promise<boolean> {
  return (await withElevation(scope, () => run('apply', { ...diff }), onElevated)) === true
}

async function run(action: string, input?: Record<string, unknown>): Promise<true> {
  await runAddonAction('tailscale', action, '', input ? { input } : {})
  return true
}

// errorCode는 조작 실패의 코드다(문구는 actionErrorKey).
export function errorCode(err: unknown): ActionErrorCode {
  return err instanceof ApiError && err.code ? err.code : 'unknown'
}

// controlBlock은 이 세션이 Tailscale을 바꿀 수 없는 이유다(tailscale.readOnly.*). 도우미 상태를 아직 받지 못했으면
// 막지 않는다(백엔드가 거절하면 오류 문구가 보인다).
export function controlBlock(helper: HelperStatus | null): ParseKeys | null {
  if (!helper) return null
  switch (helper.state) {
    case 'disabled':
    case 'unavailable':
      return 'tailscale.readOnly.helper'
    case 'none':
    case 'reauth':
      return 'tailscale.readOnly.relogin'
    case 'active':
      return helper.canElevate ? null : 'tailscale.readOnly.elevate'
  }
}
