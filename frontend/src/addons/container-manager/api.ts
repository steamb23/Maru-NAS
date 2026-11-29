// 컨테이너 관리자의 요청(GET /api/addons/container-manager, 조작)과 응답 모양 검사.
import { ApiError, fetchAddon, hasAddonSources, runAddonAction, runAddonQuery } from '../../api/client'
import { isArrayOf, isBool, isNum, isObj, isOneOf, isOptional, isStr } from '../../api/guards'
import type {
  ComposeContainer,
  ComposeContainerDetail,
  ComposeContainerInfo,
  ComposeContainerStats,
  ComposeContainerStatsResponse,
  ComposeContainersResponse,
  ComposeCreated,
  ComposeFileInput,
  ComposeFileResponse,
  ComposeGlobalEnvResponse,
  ComposeJobStarted,
  ComposeOutput,
  ComposePort,
  ComposeProject,
  ComposeProjectsResponse,
  ComposeKeyValue,
  ComposeMount,
  ComposeNetworkLink,
} from '../../api/types.gen'
import type { ContainerCommand } from './containers'
import type { ComposeCommand } from './jobs'

export const ADDON_ID = 'container-manager'

// PRUNE_UNUSED_TARGET은 network-prune·volume-prune의 대상이다(백엔드 sections.go의 pruneUnusedTarget). 서버의 조작 잠금이
// 대상마다이므로, 몇 분 걸리는 정리가 빈 대상을 쓰는 조작(compose 명령, 새 프로젝트 등)을 막지 않게 따로 둔다.
export const PRUNE_UNUSED_TARGET = 'unused'

const STATES = ['up', 'stopped', 'down'] as const

function isContainer(v: unknown): v is ComposeContainer {
  return isObj(v) && isStr(v.service) && isStr(v.image) && isStr(v.status)
}

function isPort(v: unknown): v is ComposePort {
  return (
    isObj(v) &&
    isNum(v.published) &&
    isNum(v.target) &&
    isStr(v.protocol) &&
    isArrayOf(v.addresses, isStr) &&
    isOptional(v.count, isNum)
  )
}

function isProject(v: unknown): v is ComposeProject {
  return (
    isObj(v) &&
    isStr(v.uuid) &&
    isStr(v.name) &&
    isStr(v.description) &&
    isArrayOf(v.states, (x): x is ComposeProject['states'][number] => isOneOf(x, STATES)) &&
    isArrayOf(v.containers, isContainer) &&
    isArrayOf(v.ports, isPort) &&
    isOptional(v.fileDate, isStr) &&
    isBool(v.build)
  )
}

export function isProjectsResponse(v: unknown): v is ComposeProjectsResponse {
  return (
    isObj(v) &&
    hasAddonSources(v) &&
    isBool(v.configured) &&
    isOptional(v.linkHost, isStr) &&
    isArrayOf(v.projects, isProject)
  )
}

function isFileResponse(v: unknown): v is ComposeFileResponse {
  return (
    isObj(v) &&
    isStr(v.uuid) &&
    isStr(v.name) &&
    isStr(v.description) &&
    isStr(v.body) &&
    isStr(v.env) &&
    isStr(v.override)
  )
}

function isGlobalEnv(v: unknown): v is ComposeGlobalEnvResponse {
  return isObj(v) && isBool(v.enabled) && isStr(v.body)
}

function isJobStarted(v: unknown): v is ComposeJobStarted {
  return isObj(v) && isStr(v.jobId) && v.jobId !== ''
}

function isCreated(v: unknown): v is ComposeCreated {
  return isObj(v) && isStr(v.uuid) && v.uuid !== ''
}

export function isOutput(v: unknown): v is ComposeOutput {
  return isObj(v) && isBool(v.ok) && isOptional(v.exitCode, isNum) && isStr(v.output) && isBool(v.truncated)
}

const CONTAINER_STATES = ['running', 'paused', 'restarting', 'exited', 'created', 'dead', 'removing', 'unknown'] as const
const HEALTH = ['healthy', 'unhealthy', 'starting'] as const

function isContainerInfo(v: unknown): v is ComposeContainerInfo {
  return (
    isObj(v) &&
    isStr(v.id) &&
    isStr(v.name) &&
    isStr(v.image) &&
    isOneOf(v.state, CONTAINER_STATES) &&
    isOptional(v.health, (x): x is NonNullable<ComposeContainerInfo['health']> => isOneOf(x, HEALTH)) &&
    isStr(v.status) &&
    isOptional(v.project, isStr) &&
    isOptional(v.service, isStr) &&
    isArrayOf(v.ports, isPort) &&
    isArrayOf(v.networks, isStr)
  )
}

export function isContainersResponse(v: unknown): v is ComposeContainersResponse {
  return (
    isObj(v) &&
    hasAddonSources(v) &&
    isBool(v.runtimeStopped) &&
    isOptional(v.linkHost, isStr) &&
    isArrayOf(v.containers, isContainerInfo)
  )
}

function isStats(v: unknown): v is ComposeContainerStats {
  return (
    isObj(v) &&
    isStr(v.name) &&
    isNum(v.cpu) &&
    isNum(v.memoryUsed) &&
    isNum(v.memoryLimit) &&
    isNum(v.netIn) &&
    isNum(v.netOut) &&
    isNum(v.blockIn) &&
    isNum(v.blockOut) &&
    isNum(v.pids)
  )
}

export function isStatsResponse(v: unknown): v is ComposeContainerStatsResponse {
  return isObj(v) && hasAddonSources(v) && isArrayOf(v.stats, isStats)
}

function isMount(v: unknown): v is ComposeMount {
  return (
    isObj(v) && isStr(v.type) && isStr(v.source) && isOptional(v.name, isStr) && isStr(v.destination) && isBool(v.readOnly)
  )
}

function isNetworkLink(v: unknown): v is ComposeNetworkLink {
  return isObj(v) && isStr(v.name) && isOptional(v.ipAddress, isStr) && isOptional(v.ipv6Address, isStr)
}

function isKeyValue(v: unknown): v is ComposeKeyValue {
  return isObj(v) && isStr(v.name) && isStr(v.value)
}

function isDetail(v: unknown): v is ComposeContainerDetail {
  return (
    isObj(v) &&
    isBool(v.parsed) &&
    isStr(v.id) &&
    isStr(v.name) &&
    isStr(v.image) &&
    isStr(v.imageId) &&
    isOptional(v.created, isStr) &&
    isOptional(v.startedAt, isStr) &&
    isOptional(v.finishedAt, isStr) &&
    isStr(v.state) &&
    isOptional(v.health, isStr) &&
    isNum(v.exitCode) &&
    isNum(v.restartCount) &&
    isStr(v.restartPolicy) &&
    isStr(v.command) &&
    isArrayOf(v.ports, isPort) &&
    isArrayOf(v.mounts, isMount) &&
    isArrayOf(v.networks, isNetworkLink) &&
    isArrayOf(v.env, isKeyValue) &&
    isArrayOf(v.labels, isKeyValue) &&
    isStr(v.raw)
  )
}

export function fetchProjects(signal: AbortSignal, refresh: boolean): Promise<ComposeProjectsResponse> {
  return fetchAddon(ADDON_ID, isProjectsResponse, { signal, refresh })
}

// fetchFile은 compose 파일 하나의 내용이다. 환경 변수 파일의 값이 들어 있으므로 화면 밖에 두지 않는다.
export function fetchFile(uuid: string, signal?: AbortSignal): Promise<ComposeFileResponse> {
  return fetchAddon(ADDON_ID, isFileResponse, { query: { file: uuid }, signal })
}

export function fetchGlobalEnv(signal?: AbortSignal): Promise<ComposeGlobalEnvResponse> {
  return fetchAddon(ADDON_ID, isGlobalEnv, { query: { view: 'global-env' }, signal })
}

export function fetchContainers(signal: AbortSignal, refresh: boolean): Promise<ComposeContainersResponse> {
  return fetchAddon(ADDON_ID, isContainersResponse, { query: { view: 'containers' }, signal, refresh })
}

// fetchContainerStats는 실행 중인 컨테이너의 CPU·메모리다(docker stats, 몇 초 걸린다).
export function fetchContainerStats(signal: AbortSignal, refresh: boolean): Promise<ComposeContainerStatsResponse> {
  return fetchAddon(ADDON_ID, isStatsResponse, { query: { view: 'container-stats' }, signal, refresh })
}

// fetchLiveStats는 실시간 갱신의 CPU·메모리다. OMV의 통계 캐시(기본 60초)를 거치지 않고 서버가 docker stats를 바로
// 실행하므로 한 번에 2초 남짓 걸린다. 결과는 백엔드가 세션 사이에 잠깐 함께 쓴다.
export function fetchLiveStats(signal: AbortSignal): Promise<ComposeContainerStatsResponse> {
  return runAddonQuery(ADDON_ID, 'container-stats-live', '', isStatsResponse, { signal })
}

// runContainerCommand는 컨테이너 하나에 docker 명령을 실행하고 끝날 때까지 기다린다.
export function runContainerCommand(cmd: ContainerCommand, name: string): Promise<void> {
  return runAddonAction(ADDON_ID, cmd, name)
}

// inspectContainer는 컨테이너 하나의 상세 정보(docker inspect)다. 환경 변수 값이 들어 있으므로 화면 밖에 두지 않는다.
export function inspectContainer(name: string, signal?: AbortSignal): Promise<ComposeContainerDetail> {
  return retryBusy(() => runAddonQuery(ADDON_ID, 'container-inspect', name, isDetail, { signal }), signal)
}

// pruneContainers는 정지된 컨테이너를 모두 지운다(docker container prune).
export function pruneContainers(): Promise<ComposeOutput> {
  return runAddonQuery(ADDON_ID, 'container-prune', '', isOutput)
}

// refreshCaches는 OMV와 백엔드의 목록 캐시를 비운다(새로 고침, compose 작업이 끝난 뒤). 실패해도(다른 조작이 진행 중,
// 연결 실패) 부르는 쪽은 목록을 그대로 새로 받으면 되므로 오류를 삼킨다.
export async function refreshCaches(): Promise<void> {
  try {
    await runAddonAction(ADDON_ID, 'refresh', '')
  } catch {
    // 캐시가 남으면 OMV의 캐시 시간(기본 60초) 뒤에 새 값이 온다.
  }
}

// startCommand는 고른 프로젝트에 compose 명령을 실행하는 서버 작업을 시작하고 작업 id를 돌려준다.
export async function startCommand(cmd: ComposeCommand, uuids: readonly string[]): Promise<string> {
  const res = await runAddonQuery(ADDON_ID, cmd, '', isJobStarted, { input: { uuids: [...uuids] } })
  return res.jobId
}

export async function createProject(input: ComposeFileInput): Promise<string> {
  const res = await runAddonQuery(ADDON_ID, 'create', '', isCreated, { input: { ...input } })
  return res.uuid
}

export function saveProject(uuid: string, input: ComposeFileInput): Promise<void> {
  return runAddonAction(ADDON_ID, 'save', uuid, { input: { ...input } })
}

export function deleteProject(uuid: string): Promise<void> {
  return runAddonAction(ADDON_ID, 'delete', uuid)
}

export function importProject(uuid: string): Promise<void> {
  return runAddonAction(ADDON_ID, 'import', uuid)
}

export function saveGlobalEnv(enabled: boolean, body: string): Promise<void> {
  return runAddonAction(ADDON_ID, 'global-env-save', '', { input: { enabled, body } })
}

// OutputKind는 결과를 바로 읽는 조작이다(파일 검사, 컨테이너 목록, 로그). 대상은 check·ps·logs가 프로젝트 uuid,
// container-logs가 컨테이너 이름이다.
export type OutputKind = 'check' | 'ps' | 'logs' | 'container-logs'

// 같은 조작이 서버에서 아직 진행 중이면(action_busy) 이만큼 뒤에 다시 묻는다. 브라우저가 앞 요청을 끊어도(대화상자를
// 닫았다 열기, 다시 받기) 서버는 끝까지 실행하기 때문이다. 백엔드의 결과 읽기 시간 제한(2분)까지만 기다린다.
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

// retryBusy는 결과를 읽는 조작을 부르고, 같은 대상의 조작이 서버에서 아직 진행 중이면(action_busy) 다시 부른다.
export async function retryBusy<T>(run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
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

// rejectedDetail은 docker가 명령을 하지 않았을 때(compose_rejected) 서버가 담아 준 docker 출력이다. 없으면 undefined다.
export function rejectedDetail(err: unknown): string | undefined {
  return err instanceof ApiError && err.code === 'compose_rejected' && err.detail ? err.detail : undefined
}

export function runOutput(kind: OutputKind, uuid: string, signal?: AbortSignal): Promise<ComposeOutput> {
  return retryBusy(() => runAddonQuery(ADDON_ID, kind, uuid, isOutput, { signal }), signal)
}
