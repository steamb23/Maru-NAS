// 이미지 보기의 요청(GET ?view=images, image- 조작)과 응답 모양 검사.
import { fetchAddon, hasAddonSources, runAddonQuery } from '../../api/client'
import { isArrayOf, isBool, isNum, isObj, isOneOf, isOptional, isStr } from '../../api/guards'
import type {
  ComposeImage,
  ComposeImageDetail,
  ComposeImagesResponse,
  ComposeJobStarted,
  ComposeKeyValue,
  ComposeOutput,
} from '../../api/types.gen'
import { ADDON_ID, isOutput, retryBusy } from './api'
import type { PruneMode } from './images'

const UPDATES = ['current', 'available', 'na', 'checking', 'failed', 'timeout'] as const

function isImage(v: unknown): v is ComposeImage {
  return (
    isObj(v) &&
    isStr(v.repository) &&
    isStr(v.tag) &&
    isOptional(v.ref, isStr) &&
    isOptional(v.pullRef, isStr) &&
    isArrayOf(v.ids, isStr) &&
    isArrayOf(v.digests, isStr) &&
    isBool(v.inUse) &&
    isArrayOf(v.projects, isStr) &&
    isOneOf(v.update, UPDATES) &&
    isNum(v.size) &&
    isOptional(v.created, isStr)
  )
}

export function isImagesResponse(v: unknown): v is ComposeImagesResponse {
  return (
    isObj(v) &&
    hasAddonSources(v) &&
    isBool(v.runtimeStopped) &&
    isArrayOf(v.images, isImage) &&
    isBool(v.loaded) &&
    isBool(v.local) &&
    isBool(v.loading) &&
    isOptional(v.loadingSince, isStr)
  )
}

function isKeyValue(v: unknown): v is ComposeKeyValue {
  return isObj(v) && isStr(v.name) && isStr(v.value)
}

function isImageDetail(v: unknown): v is ComposeImageDetail {
  return (
    isObj(v) &&
    isBool(v.parsed) &&
    isStr(v.id) &&
    isArrayOf(v.repoTags, isStr) &&
    isArrayOf(v.repoDigests, isStr) &&
    isOptional(v.created, isStr) &&
    isStr(v.platform) &&
    isNum(v.size) &&
    isNum(v.layers) &&
    isStr(v.entrypoint) &&
    isStr(v.command) &&
    isStr(v.workingDir) &&
    isStr(v.user) &&
    isArrayOf(v.ports, isStr) &&
    isArrayOf(v.volumes, isStr) &&
    isArrayOf(v.env, isKeyValue) &&
    isArrayOf(v.labels, isKeyValue) &&
    isStr(v.raw)
  )
}

function isJobStarted(v: unknown): v is ComposeJobStarted {
  return isObj(v) && isStr(v.jobId) && v.jobId !== ''
}

// fetchImages는 이미지 목록이다. 서버는 받는 데 오래 걸리면 그 전 목록과 loading을 준다. refresh면 받은 지 얼마 안 된
// 목록도 다시 받는다.
export function fetchImages(signal: AbortSignal, refresh: boolean): Promise<ComposeImagesResponse> {
  return fetchAddon(ADDON_ID, isImagesResponse, { query: { view: 'images' }, signal, refresh })
}

// fetchLocalImages는 레지스트리를 확인하지 않고 docker에서 바로 읽은 목록이다. 업데이트 여부는 서버가 이미 확인한 것만 들어 있다.
// 로컬 목록을 받을 수 없는 설치(Podman 등)에서는 오류 대신 서버가 지금 가진 목록을 local false로 준다.
export function fetchLocalImages(signal: AbortSignal): Promise<ComposeImagesResponse> {
  return runAddonQuery(ADDON_ID, 'image-list-local', '', isImagesResponse, { signal })
}

// removeImage는 이미지 하나(저장소:태그 또는 이미지 id)를 지운다. docker가 거절하면 compose_rejected(detail에 출력)다.
export async function removeImage(target: string): Promise<void> {
  await runAddonQuery(ADDON_ID, 'image-remove', target, isOutput)
}

// pruneImages는 컨테이너가 쓰지 않는 태그 없는 이미지(dangling) 또는 모든 이미지(all)를 지운다. docker가 거절하면
// compose_rejected(detail에 출력)다.
export function pruneImages(mode: PruneMode): Promise<ComposeOutput> {
  return runAddonQuery(ADDON_ID, 'image-prune', mode, isOutput)
}

// pullImages는 이미지 받기 작업을 시작하고 작업 id를 돌려준다.
export async function pullImages(refs: readonly string[]): Promise<string> {
  const res = await runAddonQuery(ADDON_ID, 'image-pull', '', isJobStarted, { input: { refs: [...refs] } })
  return res.jobId
}

// inspectImage는 이미지의 상세 정보(docker image inspect)다. 환경 변수 값이 들어 있을 수 있으므로 화면 밖에 두지 않는다.
export function inspectImage(target: string, signal?: AbortSignal): Promise<ComposeImageDetail> {
  return retryBusy(() => runAddonQuery(ADDON_ID, 'image-inspect', target, isImageDetail, { signal }), signal)
}
