// 컨테이너 표(시안 K1): 도구 막대(고른 컨테이너의 시작·정지·다시 시작, 하나를 골랐을 때의 로그·상세 정보, 더 보기, 상태로
// 거르기, 찾기)와 컨테이너마다 한 행. 프로젝트 표와 같은 문법이다: 행을 누르면 고르고, 행 끝 단추·우클릭 메뉴로 그 컨테이너
// 하나를 다룬다. CPU·메모리는 목록과 따로 받아 받는 동안 칸에 표시만 한다.
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type {
  ComposeContainerInfo,
  ComposeContainerStatsResponse,
  ComposeContainersResponse,
  ComposeProject,
  Job,
} from '../../api/types.gen'
import { useLanguage } from '../../i18n'
import { IconImage } from '../../icons/IconImage'
import type { ContextMenuAction, ContextMenuItem } from '../../shell/contextMenu'
import { useContextMenuStore } from '../../shell/contextMenuStore'
import { openWorkbenchRoute } from '../../shell/launchApp'
import { useContextMenuTrigger } from '../../shell/useContextMenuTrigger'
import { actionErrorKey } from '../common/actionErrors'
import type { ConnectionStatus } from '../common/usePolledData'
import { formatBytes, formatPercent } from '../common/format'
import {
  CONTAINER_COMMANDS,
  type ContainerCommand,
  type ContainerSort,
  type ContainerSortKey,
  type StateFilter,
  applicable,
  containerBadge,
  isUp,
  matchContainer,
  matchFilter,
  nextContainerSort,
  sortContainers,
  statsMap,
} from './containers'
import { CONTAINER_COMMAND_ICONS, CONTAINER_COMMAND_LABELS, CONTAINER_RUNNING_LABELS } from './labels'
import { WORKBENCH_SETTINGS_ROUTE, portLabel, portURL } from './projects'
import { HeaderCheck, RunningBar, SortHeader } from './tableParts'
import type { ContainerOps } from './useContainers'

// 도구 막대에 늘 보이는 조작과 "더 보기" 메뉴의 조작.
const MAIN_COMMANDS: readonly ContainerCommand[] = ['container-start', 'container-stop', 'container-restart']
const MORE_COMMANDS: readonly ContainerCommand[] = ['container-pause', 'container-unpause', 'container-remove']

// 포트 칸에 보이는 포트 수. 나머지는 수로 줄인다.
const MAX_PORTS = 2

const FILTERS: readonly StateFilter[] = ['all', 'running', 'stopped']

interface Props {
  data: ComposeContainersResponse | null
  stats: ComposeContainerStatsResponse | null
  statsStatus: ConnectionStatus
  // liveStats는 CPU·메모리 실시간 갱신이 켜져 있는지다.
  liveStats: boolean
  onToggleLiveStats: () => void
  // onStatsShown은 표의 CPU·메모리 열이 보이는지가 바뀔 때 부른다(좁으면 숨는다). 숨은 동안은 CPU·메모리를 받지 않는다.
  onStatsShown: (shown: boolean) => void
  disconnected: boolean
  refreshing: boolean
  // current는 진행 중인 compose 작업, other는 진행 중인 다른 서버 작업(시스템 업데이트)이다. 그동안 상태를 바꾸는 조작은
  // 백엔드가 거절하므로 막는다.
  current: Job | null
  other: Job | null
  ops: ContainerOps
  projects: readonly ComposeProject[]
  workbench: boolean
  sort: ContainerSort
  onSort: (sort: ContainerSort) => void
  onRefresh: () => void
  onStatsRetry: () => void
  onCommand: (cmd: ContainerCommand, targets: ComposeContainerInfo[]) => void
  onLogs: (c: ComposeContainerInfo) => void
  onInspect: (c: ComposeContainerInfo) => void
  onPrune: () => void
  onEditProject: (p: ComposeProject) => void
  onGoProjects: () => void
  onShowJob: () => void
}

export function ContainersPage(p: Props) {
  const { t } = useTranslation()
  const lang = useLanguage()
  const { data, sort, ops } = p
  const containers = useMemo(() => data?.containers ?? [], [data])
  const stats = useMemo(() => statsMap(p.stats?.stats), [p.stats])
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<StateFilter>('all')
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
  // 목록에서 사라진 컨테이너는 고른 것에서 뺀다. 받은 목록(이름 순서)에서 고르므로 조작은 이름 순서로 차례로 보낸다.
  const selected = useMemo(() => containers.filter((c) => picked.has(c.name)), [containers, picked])
  const collator = useMemo(() => new Intl.Collator(lang, { sensitivity: 'base', numeric: true }), [lang])
  const shown = useMemo(
    () =>
      sortContainers(
        containers.filter((c) => matchFilter(c, filter) && matchContainer(c, query)),
        sort,
        collator.compare,
        stats,
      ),
    [containers, filter, query, sort, collator, stats],
  )
  const host = data?.linkHost || location.hostname
  const projectOf = (c: ComposeContainerInfo) => (c.project ? p.projects.find((x) => x.name === c.project) : undefined)

  // 서버 작업이 도는 동안, 연결이 끊긴 동안, 조작을 보내는 동안에는 상태를 바꾸는 조작을 막는다.
  const jobBusy = p.current !== null || p.other !== null
  const opsOff = jobBusy || p.disconnected || ops.running

  const toggle = (name: string) =>
    setPicked((s) => {
      const next = new Set(s)
      if (!next.delete(name)) next.add(name)
      return next
    })
  const allShown = shown.length > 0 && shown.every((c) => picked.has(c.name))
  const someShown = shown.some((c) => picked.has(c.name))
  const toggleAll = () =>
    setPicked((s) => {
      const next = new Set(s)
      for (const c of shown) {
        if (allShown) next.delete(c.name)
        else next.add(c.name)
      }
      return next
    })

  const run = (cmd: ContainerCommand, targets: ComposeContainerInfo[]) => {
    useContextMenuStore.getState().close()
    const ok = applicable(cmd, targets)
    if (ok.length > 0) p.onCommand(cmd, ok)
  }

  // rowBusy는 그 행의 조작이 진행 중이거나 목록이 결과를 보이기를 기다리는 중인지다. 그동안 같은 행에 다른 조작을 보내지 않는다.
  const rowBusy = (name: string) => {
    const kind = ops.state.targets[name]?.kind
    return kind === 'running' || kind === 'settling'
  }

  const cmdItem = (c: ContainerCommand, targets: ComposeContainerInfo[]): ContextMenuAction => {
    const can = applicable(c, targets).some((x) => !rowBusy(x.name))
    return {
      kind: 'action',
      id: c,
      labelKey: CONTAINER_COMMAND_LABELS[c],
      icon: CONTAINER_COMMAND_ICONS[c],
      disabled: opsOff || !can,
      detailKey: jobBusy ? 'containerManager.command.busy' : undefined,
      detail: jobBusy ? undefined : CONTAINER_COMMANDS[c],
      onSelect: () => run(c, targets),
    }
  }

  // 행 하나의 메뉴(우클릭, 행 끝의 더 보기 단추).
  const rowItems = (c: ComposeContainerInfo): ContextMenuItem[] => {
    const project = projectOf(c)
    const items: ContextMenuItem[] = [
      ...MAIN_COMMANDS.map((x) => cmdItem(x, [c])),
      c.state === 'paused' ? cmdItem('container-unpause', [c]) : cmdItem('container-pause', [c]),
      { kind: 'separator', id: 's1' },
      {
        kind: 'action',
        id: 'logs',
        labelKey: 'containerManager.containers.logs',
        icon: 'format-justify-left-symbolic',
        detail: 'logs',
        onSelect: () => p.onLogs(c),
      },
      {
        kind: 'action',
        id: 'inspect',
        labelKey: 'containerManager.containers.inspect',
        icon: 'dialog-information-symbolic',
        detail: 'inspect',
        onSelect: () => p.onInspect(c),
      },
      { kind: 'separator', id: 's2' },
      cmdItem('container-remove', [c]),
    ]
    if (project) {
      items.push(
        { kind: 'separator', id: 's3' },
        {
          kind: 'action',
          id: 'edit-project',
          labelKey: 'containerManager.containers.editProject',
          icon: 'document-edit-symbolic',
          detail: project.name,
          onSelect: () => p.onEditProject(project),
        },
      )
    }
    return items
  }
  const rowMenu = useContextMenuTrigger({
    items: (el) => {
      const c = containers.find((x) => x.name === el.dataset.name)
      return c ? rowItems(c) : []
    },
  })

  // CPU·메모리 열은 표 영역 너비의 컨테이너 쿼리가 숨긴다(CSS). 기준을 두 곳에 두지 않도록 표 영역 크기가 바뀔 때마다
  // 열 머리가 그려지는지 본다. 열이 숨으면 실시간 갱신 토글도 숨기고 창에 알려 CPU·메모리 요청을 멈춘다.
  const wrapRef = useRef<HTMLDivElement>(null)
  const [statsShown, setStatsShown] = useState(true)
  const hasTable = containers.length > 0
  useLayoutEffect(() => {
    const wrap = wrapRef.current
    if (!wrap) return
    const check = () => {
      const head = wrap.querySelector('th.cmgr-num')
      setStatsShown(!head || getComputedStyle(head).display !== 'none')
    }
    check()
    const observer = new ResizeObserver(check)
    observer.observe(wrap)
    return () => observer.disconnect()
  }, [hasTable])
  const { onStatsShown } = p
  useEffect(() => {
    onStatsShown(statsShown)
  }, [onStatsShown, statsShown])

  // 도구 막대의 더 보기 메뉴. 단추 아래에 연다.
  const moreRef = useRef<HTMLButtonElement>(null)
  const openMore = (viaKeyboard: boolean) => {
    const r = moreRef.current?.getBoundingClientRect()
    if (!r) return
    const items: ContextMenuItem[] = [
      ...MORE_COMMANDS.map((c) => cmdItem(c, selected)),
      { kind: 'separator', id: 's1' },
      {
        kind: 'action',
        id: 'prune',
        labelKey: 'containerManager.containers.prune',
        icon: 'edit-clear-all-symbolic',
        detail: 'container prune',
        disabled: opsOff,
        detailKey: jobBusy ? 'containerManager.command.busy' : undefined,
        onSelect: p.onPrune,
      },
      { kind: 'separator', id: 's2' },
      {
        kind: 'action',
        id: 'refresh',
        labelKey: 'containerManager.containers.refresh',
        icon: 'view-refresh-symbolic',
        disabled: p.refreshing,
        onSelect: p.onRefresh,
      },
    ]
    useContextMenuStore.getState().openAt({ x: r.left, y: r.bottom + 4 }, items, viaKeyboard)
  }

  const one = selected.length === 1 ? selected[0] : null
  const statsFailed = p.statsStatus === 'disconnected' && !p.disconnected
  const sortHeader = (key: ContainerSortKey, label: string, className?: string) => (
    <SortHeader
      key={key}
      sortKey={key}
      label={label}
      className={className}
      sort={sort}
      onSort={(k) => p.onSort(nextContainerSort(sort, k))}
    />
  )

  return (
    <div className="cmgr-page">
      {p.disconnected && (
        <p className="addon-banner cmgr-banner" role="status">
          {t('addonWindow.disconnected')}
        </p>
      )}
      <RunningBar current={p.current} other={p.other} onShowJob={p.onShowJob} />
      {jobBusy && <p className="cmgr-hint cmgr-page-hint">{t('containerManager.containers.jobBusy')}</p>}
      {data?.failedSources?.length ? (
        <p className="cmgr-hint cmgr-page-hint">{t('containerManager.containers.servicesFailed')}</p>
      ) : null}
      <div className="cmgr-toolbar" role="toolbar" aria-label={t('containerManager.containers.toolbar')}>
        {MAIN_COMMANDS.map((c) => (
          <button
            key={c}
            type="button"
            className="cmgr-tool"
            title={`docker ${CONTAINER_COMMANDS[c]}`}
            disabled={opsOff || applicable(c, selected).length === 0}
            onClick={() => run(c, selected)}
          >
            <IconImage name={CONTAINER_COMMAND_ICONS[c]} size={16} />
            <span className="cmgr-tool-label">{t(CONTAINER_COMMAND_LABELS[c])}</span>
          </button>
        ))}
        <span className="cmgr-sep" />
        <button
          type="button"
          className="cmgr-tool"
          title="docker logs"
          aria-label={t('containerManager.containers.logs')}
          disabled={!one}
          onClick={() => one && p.onLogs(one)}
        >
          <IconImage name="format-justify-left-symbolic" size={16} />
          <span className="cmgr-tool-label">{t('containerManager.containers.logs')}</span>
        </button>
        <button
          type="button"
          className="cmgr-tool"
          title="docker inspect"
          aria-label={t('containerManager.containers.inspect')}
          disabled={!one}
          onClick={() => one && p.onInspect(one)}
        >
          <IconImage name="dialog-information-symbolic" size={16} />
          <span className="cmgr-tool-label">{t('containerManager.containers.inspect')}</span>
        </button>
        <button
          ref={moreRef}
          type="button"
          className="cmgr-tool icon"
          aria-label={t('containerManager.containers.more')}
          title={t('containerManager.containers.more')}
          aria-haspopup="menu"
          onClick={(e) => openMore(e.detail === 0)}
        >
          <IconImage name="view-more-symbolic" size={16} />
        </button>
        {selected.length > 0 && (
          <span className="cmgr-selcount">{t('containerManager.projects.selected', { count: selected.length })}</span>
        )}
        <span className="cmgr-spacer" />
        {statsShown && (
          <button
            type="button"
            className="cmgr-tool cmgr-live"
            aria-pressed={p.liveStats}
            aria-label={t('containerManager.containers.liveStatsLabel')}
            title={t('containerManager.containers.liveStatsHint')}
            onClick={p.onToggleLiveStats}
          >
            <IconImage name="utilities-system-monitor-symbolic" size={16} />
            <span className="cmgr-tool-label">{t('containerManager.containers.liveStats')}</span>
          </button>
        )}
        <div className="cmgr-segments" role="group" aria-label={t('containerManager.containers.filter.label')}>
          {FILTERS.map((f) => (
            <button
              key={f}
              type="button"
              className="cmgr-segment"
              aria-pressed={filter === f}
              onClick={() => setFilter(f)}
            >
              {t(`containerManager.containers.filter.${f}`)}
            </button>
          ))}
        </div>
        <label className="cmgr-search">
          <IconImage name="edit-find-symbolic" size={14} />
          <input
            type="search"
            value={query}
            placeholder={t('containerManager.containers.searchLabel')}
            aria-label={t('containerManager.containers.searchLabel')}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      </div>
      {statsFailed && containers.some(isUp) && (
        <div className="cmgr-stats-failed" role="status">
          <span className="cmgr-sub">{t('containerManager.containers.statsFailed')}</span>
          <button type="button" className="addon-button cmgr-small" onClick={p.onStatsRetry}>
            {t('containerManager.containers.statsRetry')}
          </button>
        </div>
      )}

      {data && containers.length === 0 && data.runtimeStopped && (
        <div className="cmgr-empty">
          <IconImage name="dialog-warning-symbolic" size={32} />
          <p className="cmgr-empty-title">{t('containerManager.containers.runtimeStopped.title')}</p>
          <p className="cmgr-empty-body">{t('containerManager.containers.runtimeStopped.body')}</p>
          {p.workbench && (
            <button type="button" className="addon-button" onClick={() => openWorkbenchRoute(WORKBENCH_SETTINGS_ROUTE)}>
              {t('containerManager.containers.runtimeStopped.action')}
              <IconImage name="external-link-symbolic" size={14} />
            </button>
          )}
        </div>
      )}
      {data && containers.length === 0 && !data.runtimeStopped && (
        <div className="cmgr-empty">
          <IconImage name="view-app-grid-symbolic" size={32} />
          <p className="cmgr-empty-title">{t('containerManager.containers.empty.title')}</p>
          <p className="cmgr-empty-body">{t('containerManager.containers.empty.body')}</p>
          <button type="button" className="addon-button primary" onClick={p.onGoProjects}>
            {t('containerManager.containers.empty.action')}
          </button>
        </div>
      )}
      {containers.length > 0 && (
        <div ref={wrapRef} className={`cmgr-table-wrap cmgr-containers-wrap${p.disconnected ? ' dim' : ''}`}>
          <table className="cmgr-table cmgr-containers">
            <thead>
              <tr>
                <th className="tight">
                  <HeaderCheck
                    checked={allShown}
                    indeterminate={someShown && !allShown}
                    disabled={shown.length === 0}
                    label={t('containerManager.containers.selectAll')}
                    onChange={toggleAll}
                  />
                </th>
                {sortHeader('name', t('containerManager.columns.name'), 'cmgr-col-name')}
                {sortHeader('state', t('containerManager.columns.state'))}
                {sortHeader('image', t('containerManager.containers.columns.image'), 'cmgr-col-image')}
                {sortHeader('cpu', t('containerManager.containers.columns.cpu'), 'cmgr-num')}
                {sortHeader('memory', t('containerManager.containers.columns.memory'), 'cmgr-num')}
                {sortHeader('ports', t('containerManager.columns.ports'), 'cmgr-col-ports')}
                <th className="tight">
                  <span className="cmgr-visually-hidden">{t('containerManager.columns.actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((c) => {
                const st = ops.state.targets[c.name]
                const s = stats.get(c.name)
                const badge = containerBadge(c)
                const ports = c.ports.slice(0, MAX_PORTS)
                const morePorts = c.ports.length - ports.length
                const statsLoading = isUp(c) && !s && p.statsStatus === 'loading'
                return (
                  <ContainerRow
                    key={c.name}
                    name={c.name}
                    selected={picked.has(c.name)}
                    handlers={rowMenu.handlers}
                    onToggle={() => toggle(c.name)}
                    error={
                      st?.kind === 'error' && (
                        <div className="row-error" role="alert">
                          <span>
                            <strong>
                              {t('actions.failedPrefix', {
                                action: t(CONTAINER_COMMAND_LABELS[st.action as ContainerCommand] ?? 'actions.working'),
                              })}
                            </strong>{' '}
                            {t(actionErrorKey(st.code))}
                          </span>
                          <button
                            type="button"
                            className="row-action-button"
                            title={t('actions.dismiss')}
                            aria-label={t('actions.dismiss')}
                            onClick={() => ops.dismiss(c.name)}
                          >
                            <IconImage name="window-close-symbolic" size={12} />
                          </button>
                        </div>
                      )
                    }
                  >
                    <td className="cmgr-col-name">
                      <div className="cmgr-name cmgr-ellipsis" title={c.name}>
                        {c.name}
                      </div>
                      <div className="cmgr-sub cmgr-ellipsis">
                        {c.project
                          ? [c.project, c.service].filter(Boolean).join(' · ')
                          : t('containerManager.containers.outside')}
                      </div>
                    </td>
                    <td>
                      {st?.kind === 'running' || st?.kind === 'settling' ? (
                        <span className="cmgr-state busy" role="status">
                          <span className="row-actions-spinner" aria-hidden="true" />
                          {t(CONTAINER_RUNNING_LABELS[st.action as ContainerCommand] ?? 'actions.working')}
                        </span>
                      ) : (
                        <span className={`cmgr-state${badge.level === 'warn' || badge.level === 'crit' ? ' level-warn' : ''}`}>
                          {badge.level !== 'none' && <span className={`status-dot ${badge.level}`} aria-hidden="true" />}
                          {t(`containerManager.containers.state.${badge.kind}`)}
                        </span>
                      )}
                      <div className="cmgr-sub cmgr-ellipsis cmgr-status" title={c.status}>
                        {c.status}
                      </div>
                    </td>
                    <td className="cmgr-col-image">
                      <div className="cmgr-mono cmgr-ellipsis" title={c.image}>
                        {c.image}
                      </div>
                    </td>
                    <td className="cmgr-num">
                      {s ? (
                        <span className="cmgr-mono">{formatPercent(s.cpu, lang)}</span>
                      ) : statsLoading ? (
                        <span className="cmgr-spinner small" role="img" aria-label={t('containerManager.containers.statsLoading')} />
                      ) : (
                        <span className="cmgr-sub">—</span>
                      )}
                    </td>
                    <td className="cmgr-num">
                      {s ? (
                        <span
                          className="cmgr-mono"
                          title={t('containerManager.containers.memoryTitle', {
                            used: formatBytes(s.memoryUsed, lang),
                            limit: formatBytes(s.memoryLimit, lang),
                          })}
                        >
                          {formatBytes(s.memoryUsed, lang)}
                        </span>
                      ) : statsLoading ? (
                        <span className="cmgr-spinner small" role="img" aria-label={t('containerManager.containers.statsLoading')} />
                      ) : (
                        <span className="cmgr-sub">—</span>
                      )}
                    </td>
                    <td className="cmgr-col-ports">
                      <div className="cmgr-states">
                        {ports.length === 0 && <span className="cmgr-sub">{t('containerManager.containers.noPorts')}</span>}
                        {ports.map((port) => {
                          const label = portLabel(port)
                          const url = portURL(port, host)
                          const key = `${port.published}/${port.target}/${port.protocol}`
                          return url ? (
                            <a key={key} className="cmgr-port cmgr-ellipsis" href={url} target="_blank" rel="noreferrer" title={label}>
                              {label}
                            </a>
                          ) : (
                            <span key={key} className="cmgr-sub cmgr-mono cmgr-ellipsis" title={label}>
                              {label}
                            </span>
                          )
                        })}
                        {morePorts > 0 && (
                          <span className="cmgr-sub">{t('containerManager.projects.morePorts', { count: morePorts })}</span>
                        )}
                      </div>
                    </td>
                    <td className="tight">
                      <span className="row-actions">
                        <button
                          type="button"
                          className="row-action-button"
                          title={t('containerManager.containers.logs')}
                          aria-label={t('actions.rowLabel', { action: t('containerManager.containers.logs'), name: c.name })}
                          onClick={() => p.onLogs(c)}
                        >
                          <IconImage name="format-justify-left-symbolic" size={16} />
                        </button>
                        <button
                          type="button"
                          className="row-action-button"
                          title={t('containerManager.containers.more')}
                          aria-label={t('actions.rowLabel', { action: t('containerManager.containers.more'), name: c.name })}
                          aria-haspopup="menu"
                          onClick={(e) => {
                            const r = e.currentTarget.getBoundingClientRect()
                            useContextMenuStore.getState().openAt({ x: r.left, y: r.bottom + 4 }, rowItems(c), e.detail === 0)
                          }}
                        >
                          <IconImage name="view-more-symbolic" size={16} />
                        </button>
                      </span>
                    </td>
                  </ContainerRow>
                )
              })}
            </tbody>
          </table>
          {shown.length === 0 && <p className="cmgr-nomatch">{t('containerManager.containers.noMatch')}</p>}
        </div>
      )}
    </div>
  )
}

interface RowProps {
  name: string
  selected: boolean
  handlers: ReturnType<typeof useContextMenuTrigger>['handlers']
  onToggle: () => void
  // error는 행 아래 줄에 그릴 마지막 조작의 실패다.
  error: ReactNode
  children: ReactNode
}

// ContainerRow는 고르기 상자와 칸들, 실패가 있으면 그 아래 줄이다.
function ContainerRow({ name, selected, handlers, onToggle, error, children }: RowProps) {
  const { t } = useTranslation()
  return (
    <>
      <tr
        className={selected ? 'sel' : undefined}
        data-name={name}
        {...handlers}
        onClick={(e) => {
          // 행 안의 단추·링크·고르기 상자는 제 일을 한다.
          if (e.target instanceof Element && e.target.closest('button, a, input')) return
          onToggle()
        }}
      >
        <td className="tight">
          <input
            type="checkbox"
            className="cmgr-check"
            checked={selected}
            aria-label={t('containerManager.projects.select', { name })}
            onChange={onToggle}
          />
        </td>
        {children}
      </tr>
      {error && (
        <tr className="cmgr-row-error" data-name={name}>
          <td colSpan={8}>{error}</td>
        </tr>
      )}
    </>
  )
}
