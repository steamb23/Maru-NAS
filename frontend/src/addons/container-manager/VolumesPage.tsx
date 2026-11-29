// 볼륨 구역 페이지(시안 V2, section.ts): 도구 막대(새 볼륨, 고른 볼륨 삭제, 하나를 골랐을 때의 상세 정보, 더 보기,
// 나누기, 찾기)와 볼륨마다 한 행. 컨테이너 표와 같은 문법이다: 행을 누르면 고르고, 행 끝 단추·우클릭 메뉴로 그 볼륨 하나를
// 다룬다. 나누기를 켜면 사용 여부로 묶고, 끄면 한 표다(V1). 크기 막대는 가장 큰 볼륨 기준이다.
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError } from '../../api/client'
import type { ComposeVolume } from '../../api/types.gen'
import { useLanguage } from '../../i18n'
import { IconImage } from '../../icons/IconImage'
import type { ContextMenuAction, ContextMenuItem } from '../../shell/contextMenu'
import { useContextMenuStore } from '../../shell/contextMenuStore'
import { useDialogs } from '../../shell/dialogPresets'
import { openWorkbenchRoute } from '../../shell/launchApp'
import { useContextMenuTrigger } from '../../shell/useContextMenuTrigger'
import { formatBytes } from '../common/format'
import { refreshCaches, rejectedDetail } from './api'
import { WORKBENCH_SETTINGS_ROUTE } from './projects'
import type { SectionPageProps } from './section'
import { HeaderCheck, RunningBar, SortHeader } from './tableParts'
import { VolumeCreateDialog } from './VolumeCreateDialog'
import { VolumeInspectDialog } from './VolumeInspectDialog'
import {
  DEFAULT_VOLUME_SORT,
  type VolumeGroup,
  type VolumeSort,
  type VolumeSortKey,
  actionableName,
  groupVolumes,
  inUse,
  matchVolume,
  maxSize,
  nextVolumeSort,
  pruneTargets,
  shortName,
  sizePercent,
  sizeTotals,
  sortVolumes,
  volumeErrorKey,
  volumeProject,
  volumePruneResult,
  volumeSummary,
} from './volumes'
import { pruneVolumes } from './volumesApi'
import { useVolumeList, useVolumeOps } from './volumesHooks'

// 워크벤치의 바인드 경로 만들기 화면(compose 플러그인).
const WORKBENCH_BIND_PATH_ROUTE = 'services/compose/volumes/createpath'

// 쓰는 컨테이너 칸에 보이는 컨테이너 수. 나머지는 수로 줄인다.
const MAX_CONTAINERS = 2
// 정리 확인 대화상자의 대상 줄에 이름을 보일 볼륨 수. 나머지는 수로 줄인다.
const MAX_PRUNE_NAMES = 3

// 표의 칸 수(고르기, 이름, 크기, 쓰는 컨테이너, 드라이버, 조작). 묶음 줄과 실패 줄이 모든 칸을 덮는다.
const COLUMNS = 6

export function VolumesPage(p: SectionPageProps) {
  const { t } = useTranslation()
  const lang = useLanguage()
  const dialogs = useDialogs()
  const list = useVolumeList(p.active)
  const { data } = list
  const volumes = useMemo(() => data?.volumes ?? [], [data])
  const disconnected = list.status === 'disconnected'
  const refreshList = list.refresh
  const ops = useVolumeOps(refreshList)
  const { settle } = ops
  useEffect(() => {
    if (data) settle(data.volumes)
  }, [data, settle])

  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<VolumeSort>(DEFAULT_VOLUME_SORT)
  const [split, setSplit] = useState(true)
  const [collapsed, setCollapsed] = useState<ReadonlySet<VolumeGroup>>(new Set())
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
  const [createOpen, setCreateOpen] = useState(false)
  const [inspectName, setInspectName] = useState<string | null>(null)
  // pruning은 이름 없는 볼륨 모두 지우기를 보내고 결과를 기다리는 중인지다(몇 분 걸릴 수 있다).
  const [pruning, setPruning] = useState(false)

  const collator = useMemo(() => new Intl.Collator(lang, { sensitivity: 'base', numeric: true }), [lang])
  const projectOf = useCallback((v: ComposeVolume) => volumeProject(v.name, p.projects), [p.projects])
  const shown = useMemo(
    () =>
      sortVolumes(
        volumes.filter((v) => matchVolume(v, query, projectOf(v)?.name)),
        sort,
        collator.compare,
      ),
    [volumes, query, projectOf, sort, collator],
  )
  const groups = useMemo(() => (split ? groupVolumes(shown) : null), [split, shown])
  // visible은 지금 표에 그린 행이다(접은 묶음은 뺀다). 모두 고르기는 이 행만 고른다.
  const visible = useMemo(
    () => (groups ? groups.filter((g) => !collapsed.has(g.group)).flatMap((g) => g.volumes) : shown),
    [groups, collapsed, shown],
  )
  const largest = useMemo(() => maxSize(volumes), [volumes])
  // 목록에서 사라진 볼륨은 고른 것에서 뺀다.
  const selected = useMemo(() => volumes.filter((v) => picked.has(v.name)), [volumes, picked])

  // 사이드바의 수와 머리글 요약. 목록을 받지 못한 채 연결이 끊겼으면 비운다.
  const { onInfo } = p
  const summary = useMemo(() => (data ? volumeSummary(data.volumes) : null), [data])
  useEffect(() => {
    if (summary) {
      onInfo({
        count: summary.count,
        summary: t('containerManager.volumes.summary', {
          count: summary.count,
          size: formatBytes(summary.size, lang),
          unused: summary.unused,
        }),
      })
    } else if (disconnected) {
      onInfo(null)
    }
  }, [onInfo, summary, disconnected, t, lang])

  // 서버 작업이 도는 동안, 연결이 끊긴 동안, 삭제·모두 지우기를 보내는 동안에는 상태를 바꾸는 조작을 막는다.
  const jobBusy = p.current !== null || p.other !== null
  const opsOff = jobBusy || disconnected || ops.running || pruning

  // rowBusy는 그 행의 삭제가 진행 중이거나 목록이 결과를 보이기를 기다리는 중인지다.
  const rowBusy = (name: string) => {
    const kind = ops.state.targets[name]?.kind
    return kind === 'running' || kind === 'settling'
  }
  const removable = (v: ComposeVolume) => !inUse(v) && actionableName(v.name) && !rowBusy(v.name)

  const toggle = (name: string) =>
    setPicked((s) => {
      const next = new Set(s)
      if (!next.delete(name)) next.add(name)
      return next
    })
  const allShown = visible.length > 0 && visible.every((v) => picked.has(v.name))
  const someShown = visible.some((v) => picked.has(v.name))
  const toggleAll = () =>
    setPicked((s) => {
      const next = new Set(s)
      for (const v of visible) {
        if (allShown) next.delete(v.name)
        else next.add(v.name)
      }
      return next
    })
  const pickAll = (list: readonly ComposeVolume[]) =>
    setPicked((s) => {
      const next = new Set(s)
      for (const v of list) next.add(v.name)
      return next
    })
  const toggleGroup = (g: VolumeGroup) =>
    setCollapsed((s) => {
      const next = new Set(s)
      if (!next.delete(g)) next.add(g)
      return next
    })

  // 삭제. 쓰는 컨테이너가 있는 볼륨(정지된 컨테이너 포함)은 docker가 지우지 않으므로 빼고, 뺀 볼륨과 그 컨테이너를 보인다.
  const remove = async (targets: readonly ComposeVolume[]) => {
    useContextMenuStore.getState().close()
    const ok = targets.filter(removable)
    if (ok.length === 0) return
    const skipped = targets.filter(inUse)
    const size = sizeTotals(ok)
    const names = ok.map(shortName).join(', ')
    const confirmed = await dialogs.confirm({
      title:
        ok.length === 1
          ? t('containerManager.volumes.confirm.remove.one', { name: shortName(ok[0]) })
          : t('containerManager.volumes.confirm.remove.many', { count: ok.length }),
      message: (
        <>
          {t('containerManager.volumes.confirm.remove.body')}
          {ok.length > 1 && (
            <span className="cmgr-confirm-targets">
              {size.size > 0
                ? t('containerManager.volumes.confirm.remove.targetsSize', { names, size: formatBytes(size.size, lang) })
                : t('containerManager.volumes.confirm.remove.targets', { names })}
            </span>
          )}
          {skipped.length > 0 && (
            <span className="cmgr-confirm-targets">
              {t('containerManager.volumes.confirm.remove.skipped', {
                list: skipped.map((v) => `${shortName(v)} (${v.containers.join(', ')})`).join(', '),
              })}
            </span>
          )}
        </>
      ),
      confirmLabel: t('containerManager.volumes.command.remove'),
      danger: true,
    })
    if (!confirmed) return
    ops.remove(ok.map((v) => v.name))
  }

  // 이름 없는 볼륨 모두 지우기(docker volume prune). 대상은 목록으로 짐작한 것이고 실제로 지운 수는 결과로 알린다.
  const prune = async () => {
    useContextMenuStore.getState().close()
    const targets = pruneTargets(volumes)
    const size = sizeTotals(targets)
    const head = targets.slice(0, MAX_PRUNE_NAMES).map(shortName)
    const rest = targets.length - head.length
    const names = rest > 0 ? `${head.join(', ')} ${t('containerManager.projects.morePorts', { count: rest })}` : head.join(', ')
    const confirmed = await dialogs.confirm({
      title: t('containerManager.volumes.confirm.prune.title'),
      message: (
        <>
          {t('containerManager.volumes.confirm.prune.body')}
          {targets.length > 0 && (
            <span className="cmgr-confirm-targets">
              {size.size > 0
                ? t('containerManager.volumes.confirm.remove.targetsSize', { names, size: formatBytes(size.size, lang) })
                : t('containerManager.volumes.confirm.prune.targets', { names })}
            </span>
          )}
        </>
      ),
      confirmLabel: t('containerManager.volumes.confirm.prune.action'),
      danger: true,
    })
    if (!confirmed) return
    setPruning(true)
    let result: { title: string; message: ReactNode }
    try {
      const res = volumePruneResult((await pruneVolumes()).output)
      result = {
        title: t('containerManager.volumes.pruneDone.title'),
        message:
          res.count > 0
            ? t('containerManager.volumes.pruneDone.body', { count: res.count, space: res.reclaimed ?? '0B' })
            : t('containerManager.volumes.pruneDone.none'),
      }
    } catch (err) {
      const code = err instanceof ApiError && err.code ? err.code : 'unknown'
      const detail = rejectedDetail(err)
      result = {
        title: t('containerManager.volumes.pruneFailed'),
        message: detail ? <pre className="cmgr-reject selectable">{detail.trimEnd()}</pre> : t(volumeErrorKey(code)),
      }
    } finally {
      setPruning(false)
    }
    // 결과 대화상자를 닫기 전에 목록이 바뀌어 있게 먼저 다시 받는다(실패해도 일부를 지웠을 수 있다).
    refreshList()
    await dialogs.alert(result)
  }

  // 새로 고침. OMV의 목록 캐시를 먼저 비운다.
  const refresh = () => {
    void refreshCaches().then(refreshList)
  }

  const removeItem = (targets: readonly ComposeVolume[]): ContextMenuAction => {
    const can = targets.some(removable)
    const used = targets.length > 0 && targets.every(inUse)
    return {
      kind: 'action',
      id: 'remove',
      labelKey: 'containerManager.volumes.command.remove',
      icon: 'user-trash-symbolic',
      disabled: opsOff || !can,
      detailKey: jobBusy ? 'containerManager.command.busy' : used ? 'containerManager.volumes.inUse' : undefined,
      detail: jobBusy || used ? undefined : 'volume rm',
      onSelect: () => void remove(targets),
    }
  }

  // 행 하나의 메뉴(우클릭, 행 끝의 더 보기 단추).
  const rowItems = (v: ComposeVolume): ContextMenuItem[] => {
    const project = projectOf(v)
    const items: ContextMenuItem[] = [
      {
        kind: 'action',
        id: 'inspect',
        labelKey: 'containerManager.volumes.command.inspect',
        icon: 'dialog-information-symbolic',
        detail: 'inspect',
        disabled: !actionableName(v.name),
        onSelect: () => setInspectName(v.name),
      },
    ]
    if (project) {
      items.push({
        kind: 'action',
        id: 'edit-project',
        labelKey: 'containerManager.containers.editProject',
        icon: 'document-edit-symbolic',
        detail: project.name,
        onSelect: () => p.onGo({ kind: 'edit', uuid: project.uuid }),
      })
    }
    items.push({ kind: 'separator', id: 's1' }, removeItem([v]))
    return items
  }
  const rowMenu = useContextMenuTrigger({
    items: (el) => {
      const v = volumes.find((x) => x.name === el.dataset.name)
      return v ? rowItems(v) : []
    },
  })

  // 도구 막대의 더 보기 메뉴. 단추 아래에 연다.
  const moreRef = useRef<HTMLButtonElement>(null)
  const openMore = (viaKeyboard: boolean) => {
    const r = moreRef.current?.getBoundingClientRect()
    if (!r) return
    const items: ContextMenuItem[] = [
      {
        kind: 'action',
        id: 'prune',
        labelKey: 'containerManager.volumes.prune',
        icon: 'edit-clear-all-symbolic',
        detail: jobBusy ? undefined : 'volume prune',
        detailKey: jobBusy ? 'containerManager.command.busy' : undefined,
        disabled: opsOff,
        onSelect: () => void prune(),
      },
      { kind: 'separator', id: 's1' },
      {
        kind: 'action',
        id: 'refresh',
        labelKey: 'containerManager.containers.refresh',
        icon: 'view-refresh-symbolic',
        disabled: list.refreshing,
        onSelect: refresh,
      },
    ]
    if (p.workbench) {
      items.push(
        { kind: 'separator', id: 's2' },
        {
          kind: 'action',
          id: 'bind-path',
          labelKey: 'containerManager.volumes.bindPath',
          icon: 'external-link-symbolic',
          onSelect: () => openWorkbenchRoute(WORKBENCH_BIND_PATH_ROUTE),
        },
      )
    }
    useContextMenuStore.getState().openAt({ x: r.left, y: r.bottom + 4 }, items, viaKeyboard)
  }

  const one = selected.length === 1 && actionableName(selected[0].name) ? selected[0] : null
  const sortHeader = (key: VolumeSortKey, label: string, className?: string) => (
    <SortHeader
      key={key}
      sortKey={key}
      label={label}
      className={className}
      sort={sort}
      onSort={(k) => setSort(nextVolumeSort(sort, k))}
    />
  )

  const row = (v: ComposeVolume) => {
    const st = ops.state.targets[v.name]
    const busy = st?.kind === 'running' || st?.kind === 'settling'
    const detail = st?.kind === 'error' ? ops.details[v.name] : undefined
    const project = projectOf(v)
    const users = v.containers.slice(0, MAX_CONTAINERS)
    const moreUsers = v.containers.length - users.length
    const pct = v.size === undefined ? 0 : sizePercent(v.size, largest)
    return (
      <VolumeRow
        key={v.name}
        name={v.name}
        label={shortName(v)}
        selected={picked.has(v.name)}
        handlers={rowMenu.handlers}
        onToggle={() => toggle(v.name)}
        error={
          st?.kind === 'error' && (
            <div role="alert">
              <div className="row-error">
                <span>
                  <strong>{t('actions.failedPrefix', { action: t('containerManager.volumes.command.remove') })}</strong>{' '}
                  {t(volumeErrorKey(st.code))}
                </span>
                <button
                  type="button"
                  className="row-action-button"
                  title={t('actions.dismiss')}
                  aria-label={t('actions.dismiss')}
                  onClick={() => ops.dismiss(v.name)}
                >
                  <IconImage name="window-close-symbolic" size={12} />
                </button>
              </div>
              {detail && <pre className="cmgr-reject selectable">{detail.trimEnd()}</pre>}
            </div>
          )
        }
      >
        <td className="cmgr-col-name">
          <div className="cmgr-name cmgr-ellipsis" title={v.name}>
            {shortName(v)}
          </div>
          {busy ? (
            <div className="cmgr-sub cmgr-state busy" role="status">
              <span className="row-actions-spinner" aria-hidden="true" />
              {t('containerManager.volumes.removing')}
            </div>
          ) : v.anonymous ? (
            <div className="cmgr-sub">{t('containerManager.volumes.anonymous')}</div>
          ) : project ? (
            <div className="cmgr-sub cmgr-ellipsis">{project.name}</div>
          ) : null}
        </td>
        <td className="cmgr-vol-col-size">
          {v.size === undefined ? (
            <span className="cmgr-sub">—</span>
          ) : (
            <span className="cmgr-vol-size">
              <span className="cmgr-vol-size-text">{formatBytes(v.size, lang)}</span>
              <span className="meter cmgr-vol-meter" aria-hidden="true">
                <span
                  className={`meter-fill${inUse(v) ? '' : ' warn'}`}
                  style={{ width: v.size > 0 ? `max(2px, ${pct}%)` : 0 }}
                />
              </span>
            </span>
          )}
        </td>
        <td className="cmgr-vol-col-containers">
          <div className="cmgr-states">
            {users.length === 0 && <span className="cmgr-sub">{t('containerManager.volumes.noContainers')}</span>}
            {users.map((c) => (
              <button
                key={c}
                type="button"
                className="cmgr-vol-link cmgr-ellipsis"
                title={c}
                onClick={() => p.onGo({ kind: 'containers' })}
              >
                {c}
              </button>
            ))}
            {moreUsers > 0 && (
              <span className="cmgr-sub" title={v.containers.slice(MAX_CONTAINERS).join(', ')}>
                {t('containerManager.projects.morePorts', { count: moreUsers })}
              </span>
            )}
          </div>
        </td>
        <td className="cmgr-vol-col-driver">
          <span className="cmgr-mono">{v.driver}</span>
        </td>
        <td className="tight">
          <span className="row-actions">
            <button
              type="button"
              className="row-action-button"
              title={t('containerManager.volumes.command.inspect')}
              aria-label={t('actions.rowLabel', { action: t('containerManager.volumes.command.inspect'), name: shortName(v) })}
              disabled={!actionableName(v.name)}
              onClick={() => setInspectName(v.name)}
            >
              <IconImage name="dialog-information-symbolic" size={16} />
            </button>
            <button
              type="button"
              className="row-action-button"
              title={t('containerManager.containers.more')}
              aria-label={t('actions.rowLabel', { action: t('containerManager.containers.more'), name: shortName(v) })}
              aria-haspopup="menu"
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect()
                useContextMenuStore.getState().openAt({ x: r.left, y: r.bottom + 4 }, rowItems(v), e.detail === 0)
              }}
            >
              <IconImage name="view-more-symbolic" size={16} />
            </button>
          </span>
        </td>
      </VolumeRow>
    )
  }

  const groupRow = (group: VolumeGroup, members: readonly ComposeVolume[]) => {
    const open = !collapsed.has(group)
    const totals = sizeTotals(members)
    const label = t(`containerManager.volumes.groups.${group}`)
    return (
      <tr key={`group:${group}`} className="cmgr-vol-group">
        <td colSpan={COLUMNS}>
          <div className="cmgr-vol-group-head">
            <button
              type="button"
              className="cmgr-vol-group-toggle"
              aria-expanded={open}
              aria-label={t(open ? 'containerManager.volumes.collapse' : 'containerManager.volumes.expand', { group: label })}
              onClick={() => toggleGroup(group)}
            >
              <IconImage name="pan-end-symbolic" size={14} className="cmgr-vol-chevron" />
              <span>{label}</span>
            </button>
            <span className="cmgr-sub">
              {t('containerManager.volumes.groupSummary', { count: totals.count, size: formatBytes(totals.size, lang) })}
              {totals.unknown > 0 && ` · ${t('containerManager.volumes.groupUnknown', { count: totals.unknown })}`}
            </span>
            <span className="cmgr-spacer" />
            {group === 'unusedNamed' && (
              <button type="button" className="addon-button cmgr-small" onClick={() => pickAll(members)}>
                {t('containerManager.volumes.selectGroup')}
              </button>
            )}
            {group === 'unusedAnonymous' && (
              <button
                type="button"
                className="addon-button cmgr-small danger"
                title="docker volume prune"
                disabled={opsOff}
                onClick={() => void prune()}
              >
                {t('containerManager.volumes.pruneGroup')}
              </button>
            )}
          </div>
        </td>
      </tr>
    )
  }

  return (
    <div className="cmgr-page">
      {disconnected && (
        <p className="addon-banner cmgr-banner" role="status">
          {t('addonWindow.disconnected')}
        </p>
      )}
      <RunningBar current={p.current} other={p.other} onShowJob={p.onShowJob} />
      <div className="cmgr-toolbar" role="toolbar" aria-label={t('containerManager.volumes.toolbar')}>
        <button
          type="button"
          className="cmgr-tool"
          title="docker volume create"
          disabled={opsOff || !data}
          onClick={() => setCreateOpen(true)}
        >
          <IconImage name="list-add-symbolic" size={16} />
          <span className="cmgr-tool-label">{t('containerManager.volumes.command.create')}</span>
        </button>
        <button
          type="button"
          className="cmgr-tool"
          title="docker volume rm"
          aria-label={t('containerManager.volumes.command.remove')}
          disabled={opsOff || !selected.some(removable)}
          onClick={() => void remove(selected)}
        >
          <IconImage name="user-trash-symbolic" size={16} />
          <span className="cmgr-tool-label">{t('containerManager.volumes.command.remove')}</span>
        </button>
        <span className="cmgr-sep" />
        <button
          type="button"
          className="cmgr-tool"
          title="docker volume inspect"
          aria-label={t('containerManager.volumes.command.inspect')}
          disabled={!one}
          onClick={() => one && setInspectName(one.name)}
        >
          <IconImage name="dialog-information-symbolic" size={16} />
          <span className="cmgr-tool-label">{t('containerManager.volumes.command.inspect')}</span>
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
        {pruning ? (
          <span className="cmgr-selcount" role="status">
            <span className="cmgr-spinner small" aria-hidden="true" />
            {t('containerManager.volumes.pruning')}
          </span>
        ) : (
          selected.length > 0 && (
            <span className="cmgr-selcount">{t('containerManager.projects.selected', { count: selected.length })}</span>
          )
        )}
        <span className="cmgr-spacer" />
        <button
          type="button"
          className={`cmgr-tool${split ? ' pressed' : ''}`}
          title={t('containerManager.volumes.splitLabel')}
          aria-label={t('containerManager.volumes.splitLabel')}
          aria-pressed={split}
          onClick={() => setSplit((v) => !v)}
        >
          <IconImage name="view-list-symbolic" size={16} />
          <span className="cmgr-tool-label">{t('containerManager.volumes.split')}</span>
        </button>
        <label className="cmgr-search">
          <IconImage name="edit-find-symbolic" size={14} />
          <input
            type="search"
            value={query}
            placeholder={t('containerManager.volumes.searchLabel')}
            aria-label={t('containerManager.volumes.searchLabel')}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      </div>

      {!data && !disconnected && (
        <div className="cmgr-empty" role="status">
          <span className="cmgr-spinner" aria-hidden="true" />
          <p className="cmgr-empty-body">{t('containerManager.volumes.loading')}</p>
        </div>
      )}
      {data && volumes.length === 0 && data.runtimeStopped && (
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
      {data && volumes.length === 0 && !data.runtimeStopped && (
        <div className="cmgr-empty">
          <IconImage name="drive-harddisk-symbolic" size={32} />
          <p className="cmgr-empty-title">{t('containerManager.volumes.empty.title')}</p>
          <button type="button" className="addon-button primary" disabled={opsOff} onClick={() => setCreateOpen(true)}>
            {t('containerManager.volumes.command.create')}
          </button>
        </div>
      )}
      {volumes.length > 0 && (
        <div className={`cmgr-table-wrap cmgr-vol-wrap${disconnected ? ' dim' : ''}`}>
          <table className="cmgr-table cmgr-vol-table">
            <thead>
              <tr>
                <th className="tight">
                  <HeaderCheck
                    checked={allShown}
                    indeterminate={someShown && !allShown}
                    disabled={visible.length === 0}
                    label={t('containerManager.volumes.selectAll')}
                    onChange={toggleAll}
                  />
                </th>
                {sortHeader('name', t('containerManager.columns.name'), 'cmgr-col-name')}
                {sortHeader('size', t('containerManager.volumes.columns.size'), 'cmgr-vol-col-size')}
                {sortHeader('containers', t('containerManager.volumes.columns.containers'), 'cmgr-vol-col-containers')}
                {sortHeader('driver', t('containerManager.volumes.columns.driver'), 'cmgr-vol-col-driver')}
                <th className="tight">
                  <span className="cmgr-visually-hidden">{t('containerManager.columns.actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {groups
                ? groups.flatMap((g) => [groupRow(g.group, g.volumes), ...(collapsed.has(g.group) ? [] : g.volumes.map(row))])
                : shown.map(row)}
            </tbody>
          </table>
          {shown.length === 0 && <p className="cmgr-nomatch">{t('containerManager.volumes.noMatch')}</p>}
        </div>
      )}

      <VolumeCreateDialog
        open={createOpen}
        existing={volumes}
        onClose={() => setCreateOpen(false)}
        onCreated={() => {
          setCreateOpen(false)
          refreshList()
        }}
        onReload={refreshList}
      />
      <VolumeInspectDialog
        name={inspectName}
        volume={volumes.find((v) => v.name === inspectName) ?? null}
        onClose={() => setInspectName(null)}
      />
    </div>
  )
}

interface RowProps {
  name: string
  // label은 고르기 상자의 이름이다(이름 없는 볼륨은 줄인 이름).
  label: string
  selected: boolean
  handlers: ReturnType<typeof useContextMenuTrigger>['handlers']
  onToggle: () => void
  // error는 행 아래 줄에 그릴 마지막 삭제의 실패다.
  error: ReactNode
  children: ReactNode
}

// VolumeRow는 고르기 상자와 칸들, 실패가 있으면 그 아래 줄이다(컨테이너 표의 행과 같다).
function VolumeRow({ name, label, selected, handlers, onToggle, error, children }: RowProps) {
  const { t } = useTranslation()
  return (
    <>
      <tr
        className={selected ? 'sel' : undefined}
        data-name={name}
        {...handlers}
        onClick={(e) => {
          // 행 안의 단추·고르기 상자는 제 일을 한다.
          if (e.target instanceof Element && e.target.closest('button, a, input')) return
          onToggle()
        }}
      >
        <td className="tight">
          <input
            type="checkbox"
            className="cmgr-check"
            checked={selected}
            aria-label={t('containerManager.projects.select', { name: label })}
            onChange={onToggle}
          />
        </td>
        {children}
      </tr>
      {error && (
        <tr className="cmgr-row-error" data-name={name}>
          <td colSpan={COLUMNS}>{error}</td>
        </tr>
      )}
    </>
  )
}
