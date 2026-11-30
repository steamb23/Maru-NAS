// 네트워크 구역(시안 N1 표, N2 행 펼치기): 도구 막대(새 네트워크, 고른 네트워크 삭제, 하나를 골랐을 때의 상세 정보, 더 보기,
// 사용 여부로 거르기, 찾기)와 네트워크마다 한 행. 행을 펼치면 연결된 컨테이너와 IP, 끊기, 컨테이너 연결이 보인다. 기본
// 네트워크(bridge, host, none)는 고르거나 삭제할 수 없다. 조작은 모두 관리자 전용이고 백엔드가 대상을 다시 검사한다.
import type { ParseKeys } from 'i18next'
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ComposeNetwork, ComposeNetworkMember, ComposeProject } from '../../api/types.gen'
import { useLanguage } from '../../i18n'
import { IconImage } from '../../icons/IconImage'
import type { ContextMenuAction, ContextMenuItem } from '../../shell/contextMenu'
import { useContextMenuStore } from '../../shell/contextMenuStore'
import { useDialogs } from '../../shell/dialogPresets'
import { openWorkbenchRoute } from '../../shell/launchApp'
import { useContextMenuTrigger } from '../../shell/useContextMenuTrigger'
import { createSharedPoll } from '../common/sharedPoll'
import { usePolledData } from '../common/usePolledData'
import { refreshCaches, rejectedDetail } from './api'
import { NetworkConnectDialog } from './NetworkConnectDialog'
import { NetworkCreateDialog } from './NetworkCreateDialog'
import { NetworkInspectDialog } from './NetworkInspectDialog'
import {
  DEFAULT_NETWORK_SORT,
  NETWORK_FILTERS,
  type NetworkFilter,
  type NetworkSort,
  type NetworkSortKey,
  canConnect,
  guessProject,
  matchNetwork,
  matchNetworkFilter,
  networkCounts,
  networkErrorKey,
  nextNetworkSort,
  pruneTargets,
  pruneWarnings,
  prunedNetworks,
  removePlan,
  sortNetworks,
  stoppedCount,
} from './networks'
import { disconnectNetwork, fetchNetworks, pruneNetworks, removeNetwork } from './networksApi'
import { WORKBENCH_SETTINGS_ROUTE } from './projects'
import type { SectionPageProps } from './section'
import { HeaderCheck, RunningBar, SortHeader } from './tableParts'

// 목록(Compose.getNetworks)은 OMV가 docker network ls와 네트워크마다 inspect를 실행해 만든다. 연결된 컨테이너의 상태가
// 바뀌는 것을 따라가되 컨테이너 보기보다 드물게 본다. 조작·새로 고침은 캐시를 비우고 바로 다시 받는다.
const NETWORKS_POLL_INTERVAL_MS = 15_000
const FETCH_TIMEOUT_MS = 30_000

const networksPoll = createSharedPoll({
  fetch: (signal, refresh) => fetchNetworks(signal, refresh),
  timeoutMs: FETCH_TIMEOUT_MS,
})

// OMV 워크벤치의 compose 네트워크 화면(이 보기에 없는 드라이버·옵션).
const WORKBENCH_NETWORKS_ROUTE = 'services/compose/networks'

// 표의 열 수(펼치기, 고르기, 이름, 드라이버, 서브넷, 연결된 컨테이너, 행 끝 단추).
const COLUMNS = 7

// Failure는 마지막 조작의 실패다. detail은 docker 출력이다.
interface Failure {
  message: ParseKeys
  detail?: string
}

// RowOp은 네트워크 행의 삭제 상태, MemberOp은 연결된 컨테이너 한 줄의 끊기 상태다.
type RowOp = { kind: 'running' } | ({ kind: 'error' } & Failure)
type MemberOp = { kind: 'running' } | ({ kind: 'error' } & Failure)

const memberKey = (network: string, container: string) => `${network}\0${container}`

// without은 key를 뺀 새 객체다.
function without<V>(m: Readonly<Record<string, V>>, key: string): Record<string, V> {
  const next = { ...m }
  delete next[key]
  return next
}

// memberDot은 연결된 컨테이너 상태의 점 색이다.
function memberDot(state: ComposeNetworkMember['state']): 'ok' | 'warn' | 'crit' | 'idle' {
  switch (state) {
    case 'running':
      return 'ok'
    case 'paused':
    case 'restarting':
      return 'warn'
    case 'dead':
      return 'crit'
    default:
      return 'idle'
  }
}

export function NetworksPage(p: SectionPageProps) {
  const { t } = useTranslation()
  const lang = useLanguage()
  const dialogs = useDialogs()
  const list = usePolledData(networksPoll, p.active, NETWORKS_POLL_INTERVAL_MS)
  const data = list.data
  const networks = useMemo(() => data?.networks ?? [], [data])
  const disconnected = list.status === 'disconnected'
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<NetworkFilter>('all')
  const [sort, setSort] = useState<NetworkSort>(DEFAULT_NETWORK_SORT)
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const [rowOps, setRowOps] = useState<Readonly<Record<string, RowOp>>>({})
  const [memberOps, setMemberOps] = useState<Readonly<Record<string, MemberOp>>>({})
  // running은 보낸 조작을 기다리는 중인지다(여럿을 고른 삭제는 하나씩 차례로 보낸다).
  const [running, setRunning] = useState(false)
  const [creating, setCreating] = useState(false)
  const [connectTo, setConnectTo] = useState<string | null>(null)
  const [inspectName, setInspectName] = useState<string | null>(null)

  // 기본 네트워크는 고르지 않는다. 목록에서 사라진 네트워크는 고른 것에서 뺀다.
  const selected = useMemo(() => networks.filter((n) => !n.builtin && picked.has(n.name)), [networks, picked])
  const collator = useMemo(() => new Intl.Collator(lang, { sensitivity: 'base', numeric: true }), [lang])
  const shown = useMemo(
    () =>
      sortNetworks(
        networks.filter((n) => matchNetworkFilter(n, filter) && matchNetwork(n, query)),
        sort,
        collator.compare,
      ),
    [networks, filter, query, sort, collator],
  )
  const projectNames = useMemo(() => p.projects.map((x) => x.name), [p.projects])
  const projectOf = (nw: ComposeNetwork): ComposeProject | undefined => {
    const name = guessProject(nw, projectNames)
    return name ? p.projects.find((x) => x.name === name) : undefined
  }

  // 사이드바의 수와 머리글 요약. 받지 못했으면 지운다(받는 중에는 마지막 값을 남긴다).
  const { onInfo } = p
  useEffect(() => {
    if (data) {
      const c = networkCounts(data.networks)
      onInfo({ count: c.count, summary: t('containerManager.networks.summary', { count: c.count, unused: c.unused }) })
    } else if (disconnected) {
      onInfo(null)
    }
  }, [data, disconnected, onInfo, t])

  // 서버 작업이 도는 동안, 연결이 끊긴 동안, 조작을 보내는 동안에는 상태를 바꾸는 조작을 막는다.
  const jobBusy = p.current !== null || p.other !== null
  const opsOff = jobBusy || disconnected || running

  const toggle = (name: string) =>
    setPicked((s) => {
      const next = new Set(s)
      if (!next.delete(name)) next.add(name)
      return next
    })
  const selectable = shown.filter((n) => !n.builtin)
  const allShown = selectable.length > 0 && selectable.every((n) => picked.has(n.name))
  const someShown = selectable.some((n) => picked.has(n.name))
  const toggleAll = () =>
    setPicked((s) => {
      const next = new Set(s)
      for (const n of selectable) {
        if (allShown) next.delete(n.name)
        else next.add(n.name)
      }
      return next
    })
  const toggleExpand = (name: string) =>
    setExpanded((s) => {
      const next = new Set(s)
      if (!next.delete(name)) next.add(name)
      return next
    })

  const refresh = () => {
    useContextMenuStore.getState().close()
    void refreshCaches().then(() => list.refresh())
  }

  // 컨테이너가 연결된 네트워크는 삭제할 수 없다고 알린다. 하나이고 프로젝트로 추정되면 그 프로젝트 편집기로 갈 수 있다.
  const showBlocked = async (blocked: readonly ComposeNetwork[]) => {
    const one = blocked.length === 1 ? blocked[0] : null
    const project = one ? projectOf(one) : undefined
    const names = (nw: ComposeNetwork) => nw.members.map((m) => m.name).join(', ')
    const id = await dialogs.message({
      title: one
        ? t('containerManager.networks.blocked.one', { name: one.name })
        : t('containerManager.networks.blocked.many', { count: blocked.length }),
      message: one ? (
        t('containerManager.networks.blocked.body', { names: names(one) })
      ) : (
        <ul className="cmgr-net-list">
          {blocked.map((nw) => (
            <li key={nw.name}>{t('containerManager.networks.blocked.item', { name: nw.name, names: names(nw) })}</li>
          ))}
        </ul>
      ),
      buttons: [
        ...(project ? [{ id: 'edit', label: t('containerManager.networks.editProject') }] : []),
        { id: 'close', labelKey: 'dialog.close', tone: 'primary' },
      ],
      focusId: 'close',
    })
    if (id === 'edit' && project) p.onGo({ kind: 'edit', uuid: project.uuid })
  }

  // 고른 네트워크를 하나씩 삭제한다. 컨테이너가 연결된 네트워크는 docker가 지우지 않으므로 이미지·볼륨처럼 빼고,
  // 뺀 네트워크와 연결된 컨테이너를 확인 대화상자에 보인다. 모두 빠지면 삭제할 수 없다고만 알린다.
  // 실패한 네트워크는 행 아래에 이유를 남긴다.
  const remove = async (targets: readonly ComposeNetwork[]) => {
    useContextMenuStore.getState().close()
    const plan = removePlan(targets)
    const blocked = plan.blocked
    const ok = plan.ok.filter((nw) => rowOps[nw.name]?.kind !== 'running')
    if (ok.length === 0) {
      if (blocked.length > 0) await showBlocked(blocked)
      return
    }
    const memberNames = (nw: ComposeNetwork) => nw.members.map((m) => m.name).join(', ')
    const confirmed = await dialogs.confirm({
      title:
        ok.length === 1
          ? t('containerManager.networks.confirm.remove.one', { name: ok[0].name })
          : t('containerManager.networks.confirm.remove.many', { count: ok.length }),
      message: (
        <>
          {t('containerManager.networks.confirm.remove.body')}
          {ok.length > 1 && (
            <span className="cmgr-confirm-targets">
              {t('containerManager.networks.confirm.targets', { names: ok.map((n) => n.name).join(', ') })}
            </span>
          )}
          {blocked.length > 0 && (
            <span className="cmgr-confirm-targets">
              {t('containerManager.networks.confirm.remove.skipped', {
                list: blocked.map((nw) => `${nw.name} (${memberNames(nw)})`).join(', '),
              })}
            </span>
          )}
        </>
      ),
      confirmLabel: t('containerManager.networks.remove'),
      danger: true,
    })
    if (!confirmed) return
    setRunning(true)
    for (const nw of ok) {
      setRowOps((s) => ({ ...s, [nw.name]: { kind: 'running' } }))
      try {
        await removeNetwork(nw.name)
        setRowOps((s) => without(s, nw.name))
        setPicked((s) => {
          const next = new Set(s)
          next.delete(nw.name)
          return next
        })
      } catch (err) {
        setRowOps((s) => ({
          ...s,
          [nw.name]: { kind: 'error', message: networkErrorKey(err), detail: rejectedDetail(err) },
        }))
      }
    }
    setRunning(false)
    list.refresh()
  }

  const disconnect = async (nw: ComposeNetwork, container: string) => {
    useContextMenuStore.getState().close()
    const key = memberKey(nw.name, container)
    setRunning(true)
    setMemberOps((s) => ({ ...s, [key]: { kind: 'running' } }))
    setExpanded((s) => (s.has(nw.name) ? s : new Set(s).add(nw.name)))
    try {
      await disconnectNetwork(nw.name, container)
      setMemberOps((s) => without(s, key))
    } catch (err) {
      setMemberOps((s) => ({ ...s, [key]: { kind: 'error', message: networkErrorKey(err), detail: rejectedDetail(err) } }))
    }
    setRunning(false)
    list.refresh()
  }

  // 사용하지 않는 네트워크 모두 지우기. 지울 것으로 보이는 네트워크와, 정지된 컨테이너만 연결돼 함께 지워질 수 있는
  // 네트워크를 확인에 보인다.
  const prune = async () => {
    useContextMenuStore.getState().close()
    const targets = pruneTargets(networks)
    const warn = pruneWarnings(networks)
    const confirmed = await dialogs.confirm({
      title: t('containerManager.networks.confirm.prune.title'),
      message: (
        <>
          {t('containerManager.networks.confirm.prune.body')}
          {targets.length > 0 && (
            <span className="cmgr-confirm-targets">
              {t('containerManager.networks.confirm.targets', { names: targets.map((n) => n.name).join(', ') })}
            </span>
          )}
          <span className="cmgr-net-warn">
            {warn.length > 0
              ? t('containerManager.networks.confirm.prune.warnNames', { names: warn.map((n) => n.name).join(', ') })
              : t('containerManager.networks.confirm.prune.warn')}
          </span>
        </>
      ),
      confirmLabel: t('containerManager.networks.confirm.prune.action'),
      danger: true,
    })
    if (!confirmed) return
    setRunning(true)
    let result: { title: string; message: ReactNode }
    try {
      const names = prunedNetworks((await pruneNetworks()).output)
      result = {
        title: t('containerManager.networks.pruneDone.title'),
        message:
          names.length > 0
            ? t('containerManager.networks.pruneDone.body', { count: names.length, names: names.join(', ') })
            : t('containerManager.networks.pruneDone.none'),
      }
    } catch (err) {
      const detail = rejectedDetail(err)
      result = {
        title: t('containerManager.networks.pruneFailed'),
        message: detail ? <pre className="cmgr-reject selectable">{detail.trimEnd()}</pre> : t(networkErrorKey(err)),
      }
    }
    setRunning(false)
    // 결과 대화상자를 닫기 전에 목록이 바뀌어 있게 먼저 다시 받는다(실패해도 일부를 지웠을 수 있다).
    list.refresh()
    await dialogs.alert(result)
  }

  const openConnect = (nw: ComposeNetwork) => {
    useContextMenuStore.getState().close()
    setConnectTo(nw.name)
  }
  const openInspect = (nw: ComposeNetwork) => {
    useContextMenuStore.getState().close()
    setInspectName(nw.name)
  }

  const busyDetail = jobBusy ? ('containerManager.command.busy' as const) : undefined

  // 행 하나의 메뉴(우클릭, 행 끝의 더 보기 단추).
  const rowItems = (nw: ComposeNetwork): ContextMenuItem[] => {
    const project = projectOf(nw)
    const connectable = canConnect(nw)
    const items: ContextMenuItem[] = [
      {
        kind: 'action',
        id: 'inspect',
        labelKey: 'containerManager.networks.inspect',
        icon: 'dialog-information-symbolic',
        detail: 'inspect',
        onSelect: () => openInspect(nw),
      },
      { kind: 'separator', id: 's1' },
      {
        kind: 'action',
        id: 'connect',
        labelKey: 'containerManager.networks.connect',
        icon: 'list-add-symbolic',
        disabled: opsOff || !connectable,
        detailKey: busyDetail,
        detail: busyDetail ? undefined : 'connect',
        onSelect: () => openConnect(nw),
      },
      {
        kind: 'submenu',
        id: 'disconnect',
        labelKey: 'containerManager.networks.disconnectMenu',
        icon: 'list-remove-symbolic',
        disabled: opsOff || !connectable || nw.members.length === 0,
        detailKey: busyDetail,
        items: nw.members.map((m) => ({
          kind: 'action' as const,
          id: m.name,
          labelKey: 'containerManager.networks.memberName' as const,
          labelParams: { name: m.name },
          disabled: memberOps[memberKey(nw.name, m.name)]?.kind === 'running',
          onSelect: () => void disconnect(nw, m.name),
        })),
      },
    ]
    if (project) {
      items.push(
        { kind: 'separator', id: 's2' },
        {
          kind: 'action',
          id: 'edit-project',
          labelKey: 'containerManager.networks.editProject',
          icon: 'document-edit-symbolic',
          detail: project.name,
          onSelect: () => p.onGo({ kind: 'edit', uuid: project.uuid }),
        },
      )
    }
    items.push(
      { kind: 'separator', id: 's3' },
      {
        kind: 'action',
        id: 'remove',
        labelKey: 'containerManager.networks.remove',
        icon: 'user-trash-symbolic',
        disabled: opsOff || nw.builtin || rowOps[nw.name]?.kind === 'running',
        detailKey: busyDetail,
        detail: busyDetail ? undefined : 'rm',
        onSelect: () => void remove([nw]),
      },
    )
    return items
  }
  const rowMenu = useContextMenuTrigger({
    items: (el) => {
      const nw = networks.find((x) => x.name === el.dataset.name)
      return nw ? rowItems(nw) : []
    },
  })

  const one = selected.length === 1 ? selected[0] : null

  // 도구 막대의 더 보기 메뉴. 단추 아래에 연다.
  const moreRef = useRef<HTMLButtonElement>(null)
  const openMore = (viaKeyboard: boolean) => {
    const r = moreRef.current?.getBoundingClientRect()
    if (!r) return
    const items: ContextMenuItem[] = [
      {
        kind: 'action',
        id: 'connect',
        labelKey: 'containerManager.networks.connect',
        icon: 'list-add-symbolic',
        disabled: opsOff || !one || !canConnect(one),
        detailKey: busyDetail,
        detail: busyDetail ? undefined : 'connect',
        onSelect: () => one && openConnect(one),
      },
      { kind: 'separator', id: 's1' },
      {
        kind: 'action',
        id: 'prune',
        labelKey: 'containerManager.networks.prune',
        icon: 'edit-clear-all-symbolic',
        disabled: opsOff,
        detailKey: busyDetail,
        detail: busyDetail ? undefined : 'network prune',
        onSelect: () => void prune(),
      },
      { kind: 'separator', id: 's2' },
      {
        kind: 'action',
        id: 'refresh',
        labelKey: 'containerManager.networks.refresh',
        icon: 'view-refresh-symbolic',
        disabled: list.refreshing,
        onSelect: refresh,
      } satisfies ContextMenuAction,
      ...(p.workbench
        ? [
            {
              kind: 'action' as const,
              id: 'workbench',
              labelKey: 'containerManager.networks.workbench' as const,
              icon: 'external-link-symbolic' as const,
              onSelect: () => openWorkbenchRoute(WORKBENCH_NETWORKS_ROUTE),
            },
          ]
        : []),
    ]
    useContextMenuStore.getState().openAt({ x: r.left, y: r.bottom + 4 }, items, viaKeyboard)
  }

  const sortHeader = (key: NetworkSortKey, label: string, className?: string) => (
    <SortHeader
      key={key}
      sortKey={key}
      label={label}
      className={className}
      sort={sort}
      onSort={(k) => setSort(nextNetworkSort(sort, k))}
    />
  )

  // 연결 대화상자의 네트워크가 목록에서 사라지면 대화상자를 닫고 잊는다(같은 이름이 다시 생겨도 저절로 열리지 않게).
  // 목록을 받기 전(data가 없을 때)에는 그대로 둔다.
  const connectNetwork = connectTo ? (networks.find((n) => n.name === connectTo) ?? null) : null
  if (connectTo !== null && data && connectNetwork === null) setConnectTo(null)

  let body: ReactNode
  if (!data) {
    body = disconnected ? (
      <div className="cmgr-empty">
        <IconImage name="dialog-error-symbolic" size={32} />
        <p className="cmgr-empty-title">{t('containerManager.networks.loadFailed')}</p>
        <button type="button" className="addon-button" onClick={list.refresh}>
          {t('containerManager.networks.reload')}
        </button>
      </div>
    ) : (
      <div className="cmgr-empty" role="status">
        <span className="cmgr-spinner" aria-hidden="true" />
        <p className="cmgr-empty-body">{t('containerManager.networks.loading')}</p>
      </div>
    )
  } else if (networks.length === 0) {
    body = data.runtimeStopped ? (
      <div className="cmgr-empty">
        <IconImage name="dialog-warning-symbolic" size={32} />
        <p className="cmgr-empty-title">{t('containerManager.networks.runtimeStopped')}</p>
        {p.workbench && (
          <button type="button" className="addon-button" onClick={() => openWorkbenchRoute(WORKBENCH_SETTINGS_ROUTE)}>
            {t('containerManager.networks.openSettings')}
            <IconImage name="external-link-symbolic" size={14} />
          </button>
        )}
      </div>
    ) : (
      <div className="cmgr-empty">
        <IconImage name="network-wired-symbolic" size={32} />
        <p className="cmgr-empty-title">{t('containerManager.networks.empty')}</p>
      </div>
    )
  } else {
    body = (
      <div className={`cmgr-table-wrap cmgr-net-wrap${disconnected ? ' dim' : ''}`}>
        <table className="cmgr-table cmgr-net-table">
          <thead>
            <tr>
              <th className="tight">
                <span className="cmgr-visually-hidden">{t('containerManager.networks.expandColumn')}</span>
              </th>
              <th className="tight">
                <HeaderCheck
                  checked={allShown}
                  indeterminate={someShown && !allShown}
                  disabled={selectable.length === 0}
                  label={t('containerManager.networks.selectAll')}
                  onChange={toggleAll}
                />
              </th>
              {sortHeader('name', t('containerManager.columns.name'), 'cmgr-col-name')}
              {sortHeader('driver', t('containerManager.networks.columns.driver'), 'cmgr-net-col-driver')}
              {sortHeader('subnet', t('containerManager.networks.columns.subnet'), 'cmgr-net-col-subnet')}
              {sortHeader('members', t('containerManager.networks.columns.members'), 'cmgr-net-col-members')}
              <th className="tight">
                <span className="cmgr-visually-hidden">{t('containerManager.columns.actions')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((nw) => (
              <NetworkRows
                key={nw.name}
                nw={nw}
                project={projectOf(nw)?.name ?? null}
                selected={picked.has(nw.name)}
                expanded={expanded.has(nw.name)}
                op={rowOps[nw.name]}
                memberOps={memberOps}
                opsOff={opsOff}
                handlers={rowMenu.handlers}
                onToggle={() => toggle(nw.name)}
                onExpand={() => toggleExpand(nw.name)}
                onInspect={() => openInspect(nw)}
                onMore={(at, viaKeyboard) => useContextMenuStore.getState().openAt(at, rowItems(nw), viaKeyboard)}
                onConnect={() => openConnect(nw)}
                onDisconnect={(m) => void disconnect(nw, m)}
                onDismiss={() => setRowOps((s) => without(s, nw.name))}
                onDismissMember={(m) => setMemberOps((s) => without(s, memberKey(nw.name, m)))}
              />
            ))}
          </tbody>
        </table>
        {shown.length === 0 && <p className="cmgr-nomatch">{t('containerManager.networks.noMatch')}</p>}
      </div>
    )
  }

  return (
    <div className="cmgr-page">
      {disconnected && data && (
        <p className="addon-banner cmgr-banner" role="status">
          {t('addonWindow.disconnected')}
        </p>
      )}
      <RunningBar current={p.current} other={p.other} onShowJob={p.onShowJob} />
      <div className="cmgr-toolbar" role="toolbar" aria-label={t('containerManager.networks.toolbar')}>
        <button
          type="button"
          className="cmgr-tool"
          title="docker network create"
          disabled={opsOff || !data}
          onClick={() => setCreating(true)}
        >
          <IconImage name="list-add-symbolic" size={16} />
          <span className="cmgr-tool-label">{t('containerManager.networks.new')}</span>
        </button>
        <button
          type="button"
          className="cmgr-tool"
          title="docker network rm"
          disabled={opsOff || selected.length === 0}
          onClick={() => void remove(selected)}
        >
          <IconImage name="user-trash-symbolic" size={16} />
          <span className="cmgr-tool-label">{t('containerManager.networks.remove')}</span>
        </button>
        <span className="cmgr-sep" />
        <button
          type="button"
          className="cmgr-tool"
          title="docker network inspect"
          aria-label={t('containerManager.networks.inspect')}
          disabled={!one}
          onClick={() => one && openInspect(one)}
        >
          <IconImage name="dialog-information-symbolic" size={16} />
          <span className="cmgr-tool-label">{t('containerManager.networks.inspect')}</span>
        </button>
        <button
          ref={moreRef}
          type="button"
          className="cmgr-tool icon"
          aria-label={t('containerManager.networks.more')}
          title={t('containerManager.networks.more')}
          aria-haspopup="menu"
          onClick={(e) => openMore(e.detail === 0)}
        >
          <IconImage name="view-more-symbolic" size={16} />
        </button>
        {selected.length > 0 && (
          <span className="cmgr-selcount">{t('containerManager.projects.selected', { count: selected.length })}</span>
        )}
        <span className="cmgr-spacer" />
        <div className="cmgr-segments" role="group" aria-label={t('containerManager.networks.filter.label')}>
          {NETWORK_FILTERS.map((f) => (
            <button
              key={f}
              type="button"
              className="cmgr-segment"
              aria-pressed={filter === f}
              onClick={() => setFilter(f)}
            >
              {t(`containerManager.networks.filter.${f}`)}
            </button>
          ))}
        </div>
        <label className="cmgr-search">
          <IconImage name="edit-find-symbolic" size={14} />
          <input
            type="search"
            value={query}
            placeholder={t('containerManager.networks.searchLabel')}
            aria-label={t('containerManager.networks.searchLabel')}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      </div>
      {body}
      <NetworkCreateDialog
        open={creating}
        networks={networks}
        onCancel={() => setCreating(false)}
        onCreated={() => {
          setCreating(false)
          list.refresh()
        }}
      />
      <NetworkConnectDialog
        network={connectNetwork}
        containers={data?.containers ?? []}
        onCancel={() => setConnectTo(null)}
        onDone={(name) => {
          setConnectTo(null)
          setExpanded((s) => (s.has(name) ? s : new Set(s).add(name)))
          list.refresh()
        }}
      />
      <NetworkInspectDialog name={inspectName} onClose={() => setInspectName(null)} />
    </div>
  )
}

interface RowsProps {
  nw: ComposeNetwork
  // project는 이름으로 추정한 compose 프로젝트다.
  project: string | null
  selected: boolean
  expanded: boolean
  op: RowOp | undefined
  memberOps: Readonly<Record<string, MemberOp>>
  opsOff: boolean
  handlers: ReturnType<typeof useContextMenuTrigger>['handlers']
  onToggle: () => void
  onExpand: () => void
  onInspect: () => void
  onMore: (at: { x: number; y: number }, viaKeyboard: boolean) => void
  onConnect: () => void
  onDisconnect: (container: string) => void
  onDismiss: () => void
  onDismissMember: (container: string) => void
}

// NetworkRows는 네트워크 한 행과, 실패가 있으면 그 아래 줄, 펼쳤으면 연결된 컨테이너 줄이다.
function NetworkRows(p: RowsProps) {
  const { t } = useTranslation()
  const { nw, op } = p
  const stopped = stoppedCount(nw)
  const memberNames = nw.members.map((m) => m.name).join(', ')
  const sub = nw.builtin
    ? t('containerManager.networks.builtin')
    : p.project
      ? t('containerManager.networks.project', { project: p.project })
      : null
  const driverSub = [nw.parent, nw.mode].filter(Boolean).join(' · ')
  const connectable = canConnect(nw)
  return (
    <>
      <tr
        className={[p.selected ? 'sel' : '', p.expanded ? 'cmgr-net-open' : ''].filter(Boolean).join(' ') || undefined}
        data-name={nw.name}
        {...p.handlers}
        onClick={(e) => {
          // 행 안의 단추·고르기 상자는 제 일을 한다. 기본 네트워크는 고르지 않는다.
          if (e.target instanceof Element && e.target.closest('button, a, input')) return
          if (!nw.builtin) p.onToggle()
        }}
      >
        <td className="tight">
          <button
            type="button"
            className="row-action-button cmgr-net-expand"
            aria-expanded={p.expanded}
            aria-label={t(p.expanded ? 'containerManager.networks.collapse' : 'containerManager.networks.expand', {
              name: nw.name,
            })}
            onClick={p.onExpand}
          >
            <IconImage name="pan-end-symbolic" size={14} />
          </button>
        </td>
        <td className="tight">
          <input
            type="checkbox"
            className="cmgr-check"
            checked={p.selected && !nw.builtin}
            disabled={nw.builtin}
            aria-label={t('containerManager.projects.select', { name: nw.name })}
            onChange={p.onToggle}
          />
        </td>
        <td className="cmgr-col-name">
          <div className="cmgr-name cmgr-ellipsis" title={nw.name}>
            {nw.name}
          </div>
          {sub && <div className="cmgr-sub cmgr-ellipsis">{sub}</div>}
        </td>
        <td className="cmgr-net-col-driver">
          <div className="cmgr-mono">{nw.driver || '—'}</div>
          {driverSub && <div className="cmgr-sub cmgr-mono cmgr-ellipsis">{driverSub}</div>}
        </td>
        <td className="cmgr-net-col-subnet">
          {nw.subnets.length === 0 ? (
            <span className="cmgr-sub">—</span>
          ) : (
            <>
              {nw.subnets.map((s) => (
                <div key={s} className="cmgr-mono cmgr-ellipsis" title={s}>
                  {s}
                </div>
              ))}
              {nw.gateways.length > 0 && (
                <div className="cmgr-sub cmgr-mono cmgr-ellipsis" title={nw.gateways.join(', ')}>
                  {nw.gateways.join(', ')}
                </div>
              )}
            </>
          )}
        </td>
        <td className="cmgr-net-col-members">
          {op?.kind === 'running' ? (
            <span className="cmgr-state busy" role="status">
              <span className="row-actions-spinner" aria-hidden="true" />
              {t('containerManager.networks.removing')}
            </span>
          ) : nw.members.length === 0 ? (
            nw.builtin ? (
              <span className="cmgr-sub">—</span>
            ) : (
              <span className="cmgr-net-unused">{t('containerManager.networks.unused')}</span>
            )
          ) : (
            <>
              <div>
                {t('containerManager.networks.members', { count: nw.members.length })}
                {stopped > 0 && (
                  <span className="cmgr-sub"> · {t('containerManager.networks.membersStopped', { count: stopped })}</span>
                )}
              </div>
              <div className="cmgr-sub cmgr-ellipsis" title={memberNames}>
                {memberNames}
              </div>
            </>
          )}
        </td>
        <td className="tight">
          <span className="row-actions">
            <button
              type="button"
              className="row-action-button"
              title={t('containerManager.networks.inspect')}
              aria-label={t('actions.rowLabel', { action: t('containerManager.networks.inspect'), name: nw.name })}
              onClick={p.onInspect}
            >
              <IconImage name="dialog-information-symbolic" size={16} />
            </button>
            <button
              type="button"
              className="row-action-button"
              title={t('containerManager.networks.more')}
              aria-label={t('actions.rowLabel', { action: t('containerManager.networks.more'), name: nw.name })}
              aria-haspopup="menu"
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect()
                p.onMore({ x: r.left, y: r.bottom + 4 }, e.detail === 0)
              }}
            >
              <IconImage name="view-more-symbolic" size={16} />
            </button>
          </span>
        </td>
      </tr>
      {op?.kind === 'error' && (
        <tr className="cmgr-row-error" data-name={nw.name}>
          <td colSpan={COLUMNS}>
            <FailureLine
              action={t('containerManager.networks.remove')}
              failure={op}
              onDismiss={p.onDismiss}
            />
          </td>
        </tr>
      )}
      {p.expanded && (
        <tr className="cmgr-net-detail" data-name={nw.name}>
          <td colSpan={COLUMNS}>
            <div className="cmgr-net-members">
              {nw.members.length === 0 && <p className="cmgr-sub">{t('containerManager.networks.noMembers')}</p>}
              {nw.members.length > 0 && (
                <ul className="cmgr-net-member-list">
                  {nw.members.map((m) => {
                    const mop = p.memberOps[memberKey(nw.name, m.name)]
                    return (
                      <li key={m.name}>
                        <div className="cmgr-net-member">
                          <span className={`status-dot ${memberDot(m.state)}`} aria-hidden="true" />
                          <span className="cmgr-net-member-name cmgr-ellipsis" title={m.name}>
                            {m.name}
                          </span>
                          <span className="cmgr-sub cmgr-net-member-state">
                            {t(`containerManager.containers.state.${m.state}`)}
                          </span>
                          <span className={`cmgr-net-member-ip${m.ipAddress ? ' cmgr-mono' : ' cmgr-sub'}`}>
                            {m.ipAddress || t('containerManager.networks.noIP')}
                          </span>
                          <span className="cmgr-spacer" />
                          {mop?.kind === 'running' ? (
                            <span className="cmgr-state busy" role="status">
                              <span className="row-actions-spinner" aria-hidden="true" />
                              {t('containerManager.networks.disconnecting')}
                            </span>
                          ) : (
                            connectable && (
                              <button
                                type="button"
                                className="addon-button cmgr-small"
                                title="docker network disconnect"
                                aria-label={t('actions.rowLabel', {
                                  action: t('containerManager.networks.disconnect'),
                                  name: m.name,
                                })}
                                disabled={p.opsOff}
                                onClick={() => p.onDisconnect(m.name)}
                              >
                                {t('containerManager.networks.disconnect')}
                              </button>
                            )
                          )}
                        </div>
                        {mop?.kind === 'error' && (
                          <FailureLine
                            action={t('containerManager.networks.disconnect')}
                            failure={mop}
                            onDismiss={() => p.onDismissMember(m.name)}
                          />
                        )}
                      </li>
                    )
                  })}
                </ul>
              )}
              {connectable && (
                <div>
                  <button
                    type="button"
                    className="addon-button cmgr-small"
                    title="docker network connect"
                    disabled={p.opsOff}
                    onClick={p.onConnect}
                  >
                    <IconImage name="list-add-symbolic" size={14} />
                    {t('containerManager.networks.connect')}
                  </button>
                </div>
              )}
            </div>
          </td>
        </tr>
      )}
    </>
  )
}

// FailureLine은 조작이 실패한 이유와 docker 출력이다.
function FailureLine({ action, failure, onDismiss }: { action: string; failure: Failure; onDismiss: () => void }) {
  const { t } = useTranslation()
  return (
    <div className="cmgr-net-failure" role="alert">
      <div className="row-error">
        <span>
          <strong>{t('actions.failedPrefix', { action })}</strong> {t(failure.message)}
        </span>
        <button
          type="button"
          className="row-action-button"
          title={t('actions.dismiss')}
          aria-label={t('actions.dismiss')}
          onClick={onDismiss}
        >
          <IconImage name="window-close-symbolic" size={12} />
        </button>
      </div>
      {failure.detail && <pre className="cmgr-reject selectable">{failure.detail}</pre>}
    </div>
  )
}
