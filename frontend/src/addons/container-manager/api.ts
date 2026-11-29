// 컨테이너 관리자의 요청(GET /api/addons/container-manager, 조작)과 응답 모양 검사.
import { ApiError, fetchAddon, hasAddonSources, runAddonAction, runAddonQuery } from '../../api/client'
import { isArrayOf, isBool, isNum, isObj, isOneOf, isOptional, isStr } from '../../api/guards'
import type {
  ComposeContainer,
  ComposeCreated,
  ComposeFileInput,
  ComposeFileResponse,
  ComposeGlobalEnvResponse,
  ComposeJobStarted,
  ComposeOutput,
  ComposePort,
  ComposeProject,
  ComposeProjectsResponse,
} from '../../api/types.gen'
import type { ComposeCommand } from './jobs'

export const ADDON_ID = 'container-manager'

const STATES = ['up', 'stopped', 'down'] as const

function isContainer(v: unknown): v is ComposeContainer {
  return isObj(v) && isStr(v.service) && isStr(v.image) && isStr(v.status)
}

function isPort(v: unknown): v is ComposePort {
  return isObj(v) && isNum(v.published) && isNum(v.target) && isStr(v.protocol) && isArrayOf(v.addresses, isStr)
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

function isOutput(v: unknown): v is ComposeOutput {
  return isObj(v) && isBool(v.ok) && isOptional(v.exitCode, isNum) && isStr(v.output) && isBool(v.truncated)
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

// OutputKind는 결과를 바로 읽는 조작이다(파일 검사, 컨테이너 목록, 로그).
export type OutputKind = 'check' | 'ps' | 'logs'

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

export async function runOutput(kind: OutputKind, uuid: string, signal?: AbortSignal): Promise<ComposeOutput> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await runAddonQuery(ADDON_ID, kind, uuid, isOutput, { signal })
    } catch (err) {
      const busy = err instanceof ApiError && err.code === 'action_busy'
      if (!busy || attempt >= BUSY_RETRY_MAX || signal?.aborted) throw err
      await delay(BUSY_RETRY_MS, signal)
    }
  }
}
