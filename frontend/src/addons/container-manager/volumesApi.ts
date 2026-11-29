// 볼륨 보기의 요청(GET ?view=volumes, volume-* 조작)과 응답 모양 검사.
import { ApiError, fetchAddon, hasAddonSources, runAddonAction, runAddonQuery } from '../../api/client'
import { isArrayOf, isBool, isNum, isObj, isOptional, isStr } from '../../api/guards'
import type {
  ComposeKeyValue,
  ComposeOutput,
  ComposeVolume,
  ComposeVolumeDetail,
  ComposeVolumeInput,
  ComposeVolumesResponse,
} from '../../api/types.gen'
import { ADDON_ID } from './api'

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

function isOutput(v: unknown): v is ComposeOutput {
  return isObj(v) && isBool(v.ok) && isOptional(v.exitCode, isNum) && isStr(v.output) && isBool(v.truncated)
}

export function fetchVolumes(signal: AbortSignal, refresh: boolean): Promise<ComposeVolumesResponse> {
  return fetchAddon(ADDON_ID, isVolumesResponse, { query: { view: 'volumes' }, signal, refresh })
}

// createVolume은 새 볼륨을 만든다. 입력에 CIFS 비밀번호가 들어 있을 수 있으므로 화면 밖에 두지 않는다.
export function createVolume(name: string, input: ComposeVolumeInput): Promise<void> {
  return runAddonAction(ADDON_ID, 'volume-create', name, { input: { ...input } })
}

// removeVolume은 볼륨 하나를 지우고(docker volume rm) 끝날 때까지 기다린다.
export function removeVolume(name: string): Promise<void> {
  return runAddonAction(ADDON_ID, 'volume-remove', name)
}

// pruneVolumes는 쓰는 컨테이너가 없는 이름 없는 볼륨을 모두 지운다(docker volume prune).
export function pruneVolumes(): Promise<ComposeOutput> {
  return runAddonQuery(ADDON_ID, 'volume-prune', '', isOutput)
}

// inspectVolume은 볼륨 하나의 상세 정보다(docker volume inspect, 비밀번호는 서버가 가림).
export function inspectVolume(name: string, signal?: AbortSignal): Promise<ComposeVolumeDetail> {
  return retryBusy(() => runAddonQuery(ADDON_ID, 'volume-inspect', name, isVolumeDetail, { signal }), signal)
}

// 같은 조작이 서버에서 아직 진행 중이면(action_busy) 이만큼 뒤에 다시 묻는다(api.ts의 retryBusy와 같다). 브라우저가 앞
// 요청을 끊어도 서버는 끝까지 실행하기 때문이다. 백엔드의 결과 읽기 시간 제한(2분)까지만 기다린다.
const BUSY_RETRY_MS = 1_000
const BUSY_RETRY_MAX = 120

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        reject(signal.reason)
      },
      { once: true },
    )
  })
}

async function retryBusy<T>(run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run()
    } catch (err) {
      const busy = err instanceof ApiError && err.code === 'action_busy'
      if (!busy || attempt >= BUSY_RETRY_MAX || signal?.aborted) throw err
      await delay(BUSY_RETRY_MS, signal)
    }
  }
}
