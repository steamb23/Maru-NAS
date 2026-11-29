// 네트워크 보기의 요청(GET ?view=networks, network-* 조작)과 응답 모양 검사.
import { fetchAddon, hasAddonSources, runAddonAction, runAddonQuery } from '../../api/client'
import { isArrayOf, isBool, isObj, isOneOf, isOptional, isStr } from '../../api/guards'
import type {
  ComposeKeyValue,
  ComposeNetwork,
  ComposeNetworkContainer,
  ComposeNetworkDetail,
  ComposeNetworkEndpoint,
  ComposeNetworkInput,
  ComposeNetworkInterfacesResponse,
  ComposeNetworkIPAM,
  ComposeNetworkMember,
  ComposeNetworksResponse,
  ComposeOutput,
} from '../../api/types.gen'
import { ADDON_ID, PRUNE_UNUSED_TARGET, isOutput, retryBusy } from './api'

const STATES = ['running', 'paused', 'restarting', 'exited', 'created', 'dead', 'removing', 'unknown'] as const

function isMember(v: unknown): v is ComposeNetworkMember {
  return isObj(v) && isStr(v.name) && isOptional(v.ipAddress, isStr) && isOneOf(v.state, STATES)
}

function isNetwork(v: unknown): v is ComposeNetwork {
  return (
    isObj(v) &&
    isStr(v.name) &&
    isStr(v.driver) &&
    isArrayOf(v.subnets, isStr) &&
    isArrayOf(v.gateways, isStr) &&
    isOptional(v.parent, isStr) &&
    isOptional(v.mode, isStr) &&
    isBool(v.builtin) &&
    isArrayOf(v.members, isMember)
  )
}

function isNetworkContainer(v: unknown): v is ComposeNetworkContainer {
  return isObj(v) && isStr(v.name) && isOneOf(v.state, STATES) && isArrayOf(v.networks, isStr)
}

export function isNetworksResponse(v: unknown): v is ComposeNetworksResponse {
  return (
    isObj(v) &&
    hasAddonSources(v) &&
    isBool(v.runtimeStopped) &&
    isArrayOf(v.networks, isNetwork) &&
    isArrayOf(v.containers, isNetworkContainer)
  )
}

function isInterfaces(v: unknown): v is ComposeNetworkInterfacesResponse {
  return isObj(v) && isArrayOf(v.interfaces, isStr)
}

function isKeyValue(v: unknown): v is ComposeKeyValue {
  return isObj(v) && isStr(v.name) && isStr(v.value)
}

function isIPAM(v: unknown): v is ComposeNetworkIPAM {
  return (
    isObj(v) &&
    isStr(v.subnet) &&
    isOptional(v.gateway, isStr) &&
    isOptional(v.ipRange, isStr) &&
    isArrayOf(v.auxAddresses, isKeyValue)
  )
}

function isEndpoint(v: unknown): v is ComposeNetworkEndpoint {
  return (
    isObj(v) &&
    isStr(v.name) &&
    isOptional(v.ipv4Address, isStr) &&
    isOptional(v.ipv6Address, isStr) &&
    isOptional(v.macAddress, isStr)
  )
}

export function isNetworkDetail(v: unknown): v is ComposeNetworkDetail {
  return (
    isObj(v) &&
    isBool(v.parsed) &&
    isStr(v.id) &&
    isStr(v.name) &&
    isStr(v.driver) &&
    isStr(v.scope) &&
    isOptional(v.created, isStr) &&
    isBool(v.internal) &&
    isBool(v.attachable) &&
    isBool(v.ipv6) &&
    isArrayOf(v.ipam, isIPAM) &&
    isArrayOf(v.options, isKeyValue) &&
    isArrayOf(v.labels, isKeyValue) &&
    isArrayOf(v.endpoints, isEndpoint) &&
    isStr(v.raw)
  )
}

export function fetchNetworks(signal: AbortSignal, refresh: boolean): Promise<ComposeNetworksResponse> {
  return fetchAddon(ADDON_ID, isNetworksResponse, { query: { view: 'networks' }, signal, refresh })
}

// fetchNetworkInterfaces는 macvlan·ipvlan의 상위 인터페이스로 고를 수 있는 장치다.
export function fetchNetworkInterfaces(signal?: AbortSignal): Promise<ComposeNetworkInterfacesResponse> {
  return fetchAddon(ADDON_ID, isInterfaces, { query: { view: 'networks', interfaces: '1' }, signal })
}

// createNetwork는 새 네트워크를 만들고 목록에 나타날 때까지 기다린다. docker가 거절하면 compose_rejected(detail에 출력)다.
export function createNetwork(name: string, input: ComposeNetworkInput): Promise<void> {
  return runAddonAction(ADDON_ID, 'network-create', name, { input: { ...input } })
}

export function removeNetwork(name: string): Promise<void> {
  return runAddonAction(ADDON_ID, 'network-remove', name)
}

// connectNetwork는 컨테이너를 네트워크에 연결한다. ip는 비우면 docker가 고른다.
export function connectNetwork(network: string, container: string, ip: string): Promise<void> {
  return runAddonAction(ADDON_ID, 'network-connect', network, { input: { container, ipAddress: ip } })
}

export function disconnectNetwork(network: string, container: string): Promise<void> {
  return runAddonAction(ADDON_ID, 'network-disconnect', network, { input: { container, ipAddress: '' } })
}

// pruneNetworks는 사용하지 않는 네트워크를 모두 지운다(docker network prune).
export function pruneNetworks(): Promise<ComposeOutput> {
  return runAddonQuery(ADDON_ID, 'network-prune', PRUNE_UNUSED_TARGET, isOutput)
}

// inspectNetwork는 네트워크 하나의 상세 정보(docker network inspect)다.
export function inspectNetwork(name: string, signal?: AbortSignal): Promise<ComposeNetworkDetail> {
  return retryBusy(() => runAddonQuery(ADDON_ID, 'network-inspect', name, isNetworkDetail, { signal }), signal)
}
