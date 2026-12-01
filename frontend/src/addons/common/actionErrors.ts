// 애드온 조작이 실패한 이유의 문구 키. 행 조작(RowActions)과 컨테이너 관리자의 컨테이너 표가 함께 쓴다.
import type { ParseKeys } from 'i18next'
import type { ActionErrorCode } from './actionState'

const ERROR_KEYS: Partial<Record<ActionErrorCode, ParseKeys>> = {
  action_busy: 'actions.error.action_busy',
  action_failed: 'actions.error.action_failed',
  action_timeout: 'actions.error.action_timeout',
  config_dirty: 'actions.error.config_dirty',
  admin_required: 'actions.error.admin_required',
  plugin_missing: 'actions.error.plugin_missing',
  backend_unavailable: 'actions.error.backend_unavailable',
  omv_error: 'actions.error.omv_error',
  omv_unavailable: 'actions.error.omv_error',
  job_busy: 'actions.error.job_busy',
  tool_missing: 'actions.error.tool_missing',
  bad_request: 'actions.error.bad_request',
  elevation_required: 'actions.error.elevation_required',
  elevation_not_allowed: 'actions.error.elevation_not_allowed',
  helper_unavailable: 'actions.error.helper_unavailable',
  helper_reauth: 'actions.error.helper_reauth',
  helper_busy: 'actions.error.helper_busy',
  tailscale_unavailable: 'actions.error.tailscale_unavailable',
  tailscale_failed: 'actions.error.tailscale_failed',
  tailscale_manual: 'actions.error.tailscale_manual',
}

// actionErrorKey는 조작 실패 이유의 문구다.
export function actionErrorKey(code: ActionErrorCode): ParseKeys {
  return ERROR_KEYS[code] ?? 'actions.error.unknown'
}
