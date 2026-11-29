// 이미지 보기의 요청(GET ?view=images, image- 조작)과 응답 모양 검사.
import { ApiError, fetchAddon, hasAddonSources, runAddonQuery } from '../../api/client'
import { isArrayOf, isBool, isNum, isObj, isOneOf, isOptional, isStr } from '../../api/guards'
import type {
  ComposeImage,
  ComposeImageDetail,
  ComposeImagesResponse,
  ComposeJobStarted,
  ComposeKeyValue,
  ComposeOutput,
} from '../../api/types.gen'
import { ADDON_ID } from './api'
import type { PruneMode } from './images'

const UPDATES = ['current', 'available', 'na', 'failed', 'timeout'] as const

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
    isArrayOf(v.images, isImage) &&
    isBool(v.loaded) &&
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

function isOutput(v: unknown): v is ComposeOutput {
  return isObj(v) && isBool(v.ok) && isOptional(v.exitCode, isNum) && isStr(v.output) && isBool(v.truncated)
}

function isJobStarted(v: unknown): v is ComposeJobStarted {
  return isObj(v) && isStr(v.jobId) && v.jobId !== ''
}

// fetchImages는 이미지 목록이다. 서버는 받는 데 오래 걸리면 그 전 목록과 loading을 준다. refresh면 받은 지 얼마 안 된
// 목록도 다시 받는다.
export function fetchImages(signal: AbortSignal, refresh: boolean): Promise<ComposeImagesResponse> {
  return fetchAddon(ADDON_ID, isImagesResponse, { query: { view: 'images' }, signal, refresh })
}

// removeImage는 이미지 하나(저장소:태그 또는 이미지 id)를 지운다. docker가 거절하면 ok가 false이고 output에 docker 출력이
// 있다(요청은 성공한다).
export function removeImage(target: string): Promise<ComposeOutput> {
  return runAddonQuery(ADDON_ID, 'image-remove', target, isOutput)
}

// pruneImages는 컨테이너가 쓰지 않는 태그 없는 이미지(dangling) 또는 모든 이미지(all)를 지운다.
export function pruneImages(mode: PruneMode): Promise<ComposeOutput> {
  return runAddonQuery(ADDON_ID, 'image-prune', mode, isOutput)
}

// pullImages는 이미지 받기 작업을 시작하고 작업 id를 돌려준다.
export async function pullImages(refs: readonly string[]): Promise<string> {
  const res = await runAddonQuery(ADDON_ID, 'image-pull', '', isJobStarted, { input: { refs: [...refs] } })
  return res.jobId
}

// 같은 대상의 조작이 서버에서 아직 진행 중이면(action_busy) 이만큼 뒤에 다시 묻는다(대화상자를 닫았다 열어도 서버는 앞
// 요청을 끝까지 실행한다). 백엔드의 결과 읽기 시간 제한(2분)까지만 기다린다.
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

// inspectImage는 이미지의 상세 정보(docker image inspect)다. 환경 변수 값이 들어 있을 수 있으므로 화면 밖에 두지 않는다.
export async function inspectImage(target: string, signal?: AbortSignal): Promise<ComposeImageDetail> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await runAddonQuery(ADDON_ID, 'image-inspect', target, isImageDetail, { signal })
    } catch (err) {
      const busy = err instanceof ApiError && err.code === 'action_busy'
      if (!busy || attempt >= BUSY_RETRY_MAX || signal?.aborted) throw err
      await delay(BUSY_RETRY_MS, signal)
    }
  }
}
