// 볼륨 보기의 요청(GET ?view=volumes, volume-* 조작)과 응답 모양 검사.
import { fetchAddon, hasAddonSources, runAddonAction, runAddonQuery } from '../../api/client'
import { isArrayOf, isBool, isNum, isObj, isOptional, isStr } from '../../api/guards'
import type {
  ComposeKeyValue,
  ComposeOutput,
  ComposeVolume,
  ComposeVolumeDetail,
  ComposeVolumeInput,
  ComposeVolumesResponse,
} from '../../api/types.gen'
import { ADDON_ID, PRUNE_UNUSED_TARGET, isOutput, retryBusy } from './api'

function isVolume(v: unknown): v is ComposeVolume {
  return (
    isObj(v) &&
    isStr(v.name) &&
    isStr(v.driver) &&
    isStr(v.mountpoint) &&
    isOptional(v.size, isNum) &&
    isArrayOf(v.containers, isStr) &&
    isBool(v.anonymous)
  )
}

export function isVolumesResponse(v: unknown): v is ComposeVolumesResponse {
  return isObj(v) && hasAddonSources(v) && isBool(v.runtimeStopped) && isArrayOf(v.volumes, isVolume)
}

function isKeyValue(v: unknown): v is ComposeKeyValue {
  return isObj(v) && isStr(v.name) && isStr(v.value)
}

export function isVolumeDetail(v: unknown): v is ComposeVolumeDetail {
  return (
    isObj(v) &&
    isBool(v.parsed) &&
    isStr(v.name) &&
    isStr(v.driver) &&
    isStr(v.mountpoint) &&
    isStr(v.scope) &&
    isOptional(v.created, isStr) &&
    isArrayOf(v.options, isKeyValue) &&
    isArrayOf(v.labels, isKeyValue) &&
    isStr(v.raw)
  )
}

export function fetchVolumes(signal: AbortSignal, refresh: boolean): Promise<ComposeVolumesResponse> {
  return fetchAddon(ADDON_ID, isVolumesResponse, { query: { view: 'volumes' }, signal, refresh })
}

// createVolume은 새 볼륨을 만든다. 입력에 CIFS 비밀번호가 들어 있을 수 있으므로 화면 밖에 두지 않는다.
export function createVolume(name: string, input: ComposeVolumeInput): Promise<void> {
  return runAddonAction(ADDON_ID, 'volume-create', name, { input: { ...input } })
}

// removeVolume은 볼륨 하나를 지우고(docker volume rm) 끝날 때까지 기다린다. docker가 거절하면 compose_rejected(detail에
// 출력)다.
export function removeVolume(name: string): Promise<void> {
  return runAddonAction(ADDON_ID, 'volume-remove', name)
}

// pruneVolumes는 쓰는 컨테이너가 없는 이름 없는 볼륨을 모두 지운다(docker volume prune). docker가 거절하면
// compose_rejected(detail에 출력)다.
export function pruneVolumes(): Promise<ComposeOutput> {
  return runAddonQuery(ADDON_ID, 'volume-prune', PRUNE_UNUSED_TARGET, isOutput)
}

// inspectVolume은 볼륨 하나의 상세 정보다(docker volume inspect, 비밀번호는 서버가 가림).
export function inspectVolume(name: string, signal?: AbortSignal): Promise<ComposeVolumeDetail> {
  return retryBusy(() => runAddonQuery(ADDON_ID, 'volume-inspect', name, isVolumeDetail, { signal }), signal)
}
