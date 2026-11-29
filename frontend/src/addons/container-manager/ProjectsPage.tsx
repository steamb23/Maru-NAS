// 프로젝트 표(시안 A1): 도구 막대(새 프로젝트, 고른 프로젝트 하나의 편집, 고른 프로젝트의 명령, 찾기)와 compose 파일마다 한 행.
// 행을 누르면 고르고, 행 끝 단추·우클릭 메뉴로 그 프로젝트 하나를 다룬다. 열 머리글을 누르면 그 열로 정렬한다.
// 정렬은 보이는 순서만 바꾸며, 여러 프로젝트에 보내는 명령은 정렬과 상관없이 이름 순서(받은 목록 순서)다.
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ComposeProject, ComposeProjectsResponse, Job } from '../../api/types.gen'
import { useLanguage } from '../../i18n'
import { IconImage } from '../../icons/IconImage'
import type { ContextMenuAction, ContextMenuItem } from '../../shell/contextMenu'
import { useContextMenuStore } from '../../shell/contextMenuStore'
import { openWorkbenchRoute } from '../../shell/launchApp'
import { useContextMenuTrigger } from '../../shell/useContextMenuTrigger'
import { formatDateTime, formatTime } from '../common/format'
import type { OutputKind } from './api'
import { type ComposeCommand, composeJobHeading, stepProgress } from './jobs'
import { COMMAND_ARGS, COMMAND_ICONS, COMMAND_LABELS, type StartError } from './labels'
import {
  type ProjectSort,
  type ProjectSortKey,
  WORKBENCH_SETTINGS_ROUTE,
  commandEnabled,
  matchProject,
  nextProjectSort,
  portLabel,
  portURL,
  servicesSummary,
  sortProjects,
  stateBadges,
} from './projects'

// 도구 막대에 늘 보이는 명령과 "더 보기" 메뉴의 명령.
const MAIN_COMMANDS: readonly ComposeCommand[] = ['up', 'restart', 'stop', 'down', 'pull']
const MORE_COMMANDS: readonly ComposeCommand[] = ['up-orphans', 'down-orphans']
const BUILD_COMMANDS: readonly ComposeCommand[] = ['build', 'build-pull', 'build-nocache']

// 포트 칸에 보이는 포트 수. 나머지는 수로 줄인다.
const MAX_PORTS = 3

interface Props {
  data: ComposeProjectsResponse | null
  disconnected: boolean
  refreshing: boolean
  // current는 진행 중인 compose 작업, other는 진행 중인 다른 서버 작업(시스템 업데이트)이다.
  current: Job | null
  other: Job | null
  // busy면 새 명령을 시작할 수 없다(진행 중인 작업이 있거나 시작하는 중).
  busy: boolean
  startError: StartError | null
  workbench: boolean
  // 표의 정렬. 편집기에 다녀와도 남도록 창이 가진다.
  sort: ProjectSort
  onSort: (sort: ProjectSort) => void
  onDismissError: () => void
  onRefresh: () => void
  onNew: () => void
  onEdit: (p: ComposeProject) => void
  onCommand: (cmd: ComposeCommand, targets: ComposeProject[]) => void
  onOutput: (kind: OutputKind, p: ComposeProject) => void
  onDelete: (p: ComposeProject) => void
  onImport: (p: ComposeProject) => void
  onShowJob: () => void
}

export function ProjectsPage(p: Props) {
  const { t } = useTranslation()
  const lang = useLanguage()
  const { data, sort } = p
  const projects = useMemo(() => data?.projects ?? [], [data])
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
  // 목록에서 사라진 프로젝트는 고른 것에서 뺀다. 받은 목록(이름 순서)에서 고르므로 명령은 정렬과 상관없이 이름 순서다.
  const selected = useMemo(() => projects.filter((x) => picked.has(x.uuid)), [projects, picked])
  const collator = useMemo(() => new Intl.Collator(lang, { sensitivity: 'base', numeric: true }), [lang])
  const shown = useMemo(
    () => sortProjects(projects.filter((x) => matchProject(x, query)), sort, collator.compare),
    [projects, query, sort, collator],
  )
  const sortHeader = (key: ProjectSortKey, label: string, className?: string) => (
    <SortHeader key={key} sortKey={key} label={label} className={className} sort={sort} onSort={p.onSort} />
  )
  const host = data?.linkHost || location.hostname

  const toggle = (uuid: string) =>
    setPicked((s) => {
      const next = new Set(s)
      if (!next.delete(uuid)) next.add(uuid)
      return next
    })
  const allShown = shown.length > 0 && shown.every((x) => picked.has(x.uuid))
  const someShown = shown.some((x) => picked.has(x.uuid))
  const toggleAll = () =>
    setPicked((s) => {
      const next = new Set(s)
      for (const x of shown) {
        if (allShown) next.delete(x.uuid)
        else next.add(x.uuid)
      }
      return next
    })

  const run = (cmd: ComposeCommand, targets: ComposeProject[]) => {
    useContextMenuStore.getState().close()
    p.onCommand(cmd, targets)
  }

  // 행 하나의 메뉴(우클릭, 행 끝의 더 보기 단추).
  const rowItems = (x: ComposeProject): ContextMenuItem[] => {
    const cmd = (c: ComposeCommand): ContextMenuAction => ({
      kind: 'action',
      id: c,
      labelKey: COMMAND_LABELS[c],
      disabled: p.busy || !commandEnabled(c, [x]),
      detailKey: p.busy ? 'containerManager.command.busy' : undefined,
      onSelect: () => run(c, [x]),
    })
    const out = (kind: OutputKind, labelKey: ContextMenuAction['labelKey'], detail: string): ContextMenuAction => ({
      kind: 'action',
      id: kind,
      labelKey,
      detail,
      onSelect: () => p.onOutput(kind, x),
    })
    return [
      { kind: 'action', id: 'edit', labelKey: 'containerManager.row.edit', onSelect: () => p.onEdit(x) },
      { kind: 'separator', id: 's1' },
      ...MAIN_COMMANDS.map(cmd),
      ...(x.build ? [cmd('build')] : []),
      { kind: 'separator', id: 's2' },
      out('check', 'containerManager.row.check', 'config'),
      out('ps', 'containerManager.row.ps', 'ps'),
      out('logs', 'containerManager.row.logs', 'logs'),
      { kind: 'separator', id: 's3' },
      {
        kind: 'action',
        id: 'import',
        labelKey: 'containerManager.row.import',
        onSelect: () => p.onImport(x),
      },
      {
        kind: 'action',
        id: 'delete',
        labelKey: 'containerManager.row.delete',
        disabled: p.busy,
        detailKey: p.busy ? 'containerManager.command.busy' : undefined,
        onSelect: () => p.onDelete(x),
      },
    ]
  }
  const rowMenu = useContextMenuTrigger({
    items: (el) => {
      const x = projects.find((y) => y.uuid === el.dataset.uuid)
      return x ? rowItems(x) : []
    },
  })

  // 도구 막대의 더 보기 메뉴. 단추 아래에 연다.
  const moreRef = useRef<HTMLButtonElement>(null)
  const openMore = (viaKeyboard: boolean) => {
    const r = moreRef.current?.getBoundingClientRect()
    if (!r) return
    const cmd = (c: ComposeCommand): ContextMenuAction => {
      const ok = commandEnabled(c, selected)
      return {
        kind: 'action',
        id: c,
        labelKey: COMMAND_LABELS[c],
        disabled: p.busy || !ok,
        detailKey: ok || selected.length === 0 ? undefined : 'containerManager.command.buildOnly',
        detail: COMMAND_ARGS[c],
        onSelect: () => run(c, selected),
      }
    }
    const items: ContextMenuItem[] = [
      ...MORE_COMMANDS.map(cmd),
      { kind: 'separator', id: 's1' },
      ...BUILD_COMMANDS.map(cmd),
      { kind: 'separator', id: 's2' },
      {
        kind: 'action',
        id: 'refresh',
        labelKey: 'containerManager.toolbar.refresh',
        disabled: p.refreshing,
        onSelect: p.onRefresh,
      },
    ]
    useContextMenuStore.getState().openAt({ x: r.left, y: r.bottom + 4 }, items, viaKeyboard)
  }

  const commandsOff = p.busy || selected.length === 0
  // 편집기는 프로젝트 하나만 열므로 하나를 골랐을 때만 연다. 진행 중인 작업이 있어도 편집은 막지 않는다(행 메뉴와 같다).
  const editTarget = selected.length === 1 ? selected[0] : null

  return (
    <div className="cmgr-page">
      {p.disconnected && (
        <p className="addon-banner cmgr-banner" role="status">
          {t('addonWindow.disconnected')}
        </p>
      )}
      <RunningBar current={p.current} other={p.other} onShowJob={p.onShowJob} />
      {p.startError && (
        <div className="cmgr-notice error" role="alert">
          <IconImage name="dialog-error-symbolic" size={16} />
          <div className="cmgr-notice-text">
            <strong>{t(p.startError === 'busy' ? 'containerManager.start.busy.title' : 'containerManager.start.failed.title')}</strong>
            <span>{t(p.startError === 'busy' ? 'containerManager.start.busy.body' : 'containerManager.start.failed.body')}</span>
          </div>
          <button
            type="button"
            className="cmgr-close"
            aria-label={t('actions.dismiss')}
            title={t('actions.dismiss')}
            onClick={p.onDismissError}
          >
            <IconImage name="window-close-symbolic" size={12} />
          </button>
        </div>
      )}
      <div className="cmgr-toolbar" role="toolbar" aria-label={t('containerManager.toolbar.label')}>
        <button type="button" className="cmgr-tool" disabled={data?.configured === false} onClick={p.onNew}>
          <IconImage name="list-add-symbolic" size={16} />
          {t('containerManager.toolbar.new')}
        </button>
        <button
          type="button"
          className="cmgr-tool"
          aria-label={t('containerManager.toolbar.edit')}
          title={t(editTarget ? 'containerManager.toolbar.edit' : 'containerManager.toolbar.editOne')}
          disabled={!editTarget}
          onClick={() => editTarget && p.onEdit(editTarget)}
        >
          <IconImage name="document-edit-symbolic" size={16} />
          <span className="cmgr-tool-label">{t('containerManager.toolbar.edit')}</span>
        </button>
        <span className="cmgr-sep" />
        {MAIN_COMMANDS.map((c) => (
          <button
            key={c}
            type="button"
            className="cmgr-tool"
            title={`docker compose ${COMMAND_ARGS[c]}`}
            disabled={commandsOff}
            onClick={() => run(c, selected)}
          >
            <IconImage name={COMMAND_ICONS[c]} size={16} />
            <span className="cmgr-tool-label">{t(COMMAND_LABELS[c])}</span>
          </button>
        ))}
        <button
          ref={moreRef}
          type="button"
          className="cmgr-tool icon"
          aria-label={t('containerManager.toolbar.more')}
          title={t('containerManager.toolbar.more')}
          aria-haspopup="menu"
          onClick={(e) => openMore(e.detail === 0)}
        >
          <IconImage name="view-more-symbolic" size={16} />
        </button>
        {selected.length > 0 && (
          <span className="cmgr-selcount">{t('containerManager.projects.selected', { count: selected.length })}</span>
        )}
        <span className="cmgr-spacer" />
        <label className="cmgr-search">
          <IconImage name="edit-find-symbolic" size={14} />
          <input
            type="search"
            value={query}
            placeholder={t('containerManager.projects.search')}
            aria-label={t('containerManager.projects.searchLabel')}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      </div>

      {data && !data.configured && (
        <div className="cmgr-empty">
          <IconImage name="dialog-information-symbolic" size={32} />
          <p className="cmgr-empty-title">{t('containerManager.notConfigured.title')}</p>
          <p className="cmgr-empty-body">{t('containerManager.notConfigured.body')}</p>
          {p.workbench && (
            <button type="button" className="addon-button" onClick={() => openWorkbenchRoute(WORKBENCH_SETTINGS_ROUTE)}>
              {t('containerManager.notConfigured.action')}
              <IconImage name="external-link-symbolic" size={14} />
            </button>
          )}
        </div>
      )}
      {data?.configured && projects.length === 0 && (
        <div className="cmgr-empty">
          <IconImage name="package-x-generic-symbolic" size={32} />
          <p className="cmgr-empty-title">{t('containerManager.empty.title')}</p>
          <p className="cmgr-empty-body">{t('containerManager.empty.body')}</p>
          <button type="button" className="addon-button primary" onClick={p.onNew}>
            {t('containerManager.toolbar.new')}
          </button>
        </div>
      )}
      {data?.configured && projects.length > 0 && (
        <div className={`cmgr-table-wrap${p.disconnected ? ' dim' : ''}`}>
          <table className="cmgr-table">
            <thead>
              <tr>
                <th className="tight">
                  <HeaderCheck
                    checked={allShown}
                    indeterminate={someShown && !allShown}
                    disabled={shown.length === 0}
                    label={t('containerManager.projects.selectAll')}
                    onChange={toggleAll}
                  />
                </th>
                {sortHeader('name', t('containerManager.columns.name'), 'cmgr-col-name')}
                {sortHeader('state', t('containerManager.columns.state'))}
                {sortHeader('services', t('containerManager.columns.services'))}
                {sortHeader('ports', t('containerManager.columns.ports'))}
                {sortHeader('modified', t('containerManager.columns.modified'), 'cmgr-col-modified')}
                <th className="tight">
                  <span className="cmgr-visually-hidden">{t('containerManager.columns.actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((x) => (
                <ProjectRow
                  key={x.uuid}
                  project={x}
                  host={host}
                  selected={picked.has(x.uuid)}
                  handlers={rowMenu.handlers}
                  onToggle={() => toggle(x.uuid)}
                  onEdit={() => p.onEdit(x)}
                  onMore={(el, viaKeyboard) => {
                    const r = el.getBoundingClientRect()
                    useContextMenuStore.getState().openAt({ x: r.left, y: r.bottom + 4 }, rowItems(x), viaKeyboard)
                  }}
                />
              ))}
            </tbody>
          </table>
          {shown.length === 0 && <p className="cmgr-nomatch">{t('containerManager.projects.noMatch')}</p>}
        </div>
      )}
    </div>
  )
}

// SortHeader는 정렬할 수 있는 열 머리글이다. 누르면 그 열로 정렬하고, 같은 열을 다시 누르면 방향을 바꾼다.
function SortHeader(p: {
  sortKey: ProjectSortKey
  label: string
  className?: string
  sort: ProjectSort
  onSort: (sort: ProjectSort) => void
}) {
  const active = p.sort.key === p.sortKey
  return (
    <th className={p.className} aria-sort={active ? (p.sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
      <button
        type="button"
        className={`cmgr-sort-button${active ? ' sorted' : ''}`}
        onClick={() => p.onSort(nextProjectSort(p.sort, p.sortKey))}
      >
        {p.label}
        {active && <span className={`cmgr-sort ${p.sort.dir}`} aria-hidden="true" />}
      </button>
    </th>
  )
}

// HeaderCheck는 머리 줄의 모두 고르기다. 일부만 골랐으면 indeterminate로 보인다(속성으로만 줄 수 있다).
function HeaderCheck(p: { checked: boolean; indeterminate: boolean; disabled: boolean; label: string; onChange: () => void }) {
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = p.indeterminate
  }, [p.indeterminate])
  return (
    <input
      ref={ref}
      type="checkbox"
      className="cmgr-check"
      checked={p.checked}
      disabled={p.disabled}
      aria-label={p.label}
      onChange={p.onChange}
    />
  )
}

interface RowProps {
  project: ComposeProject
  host: string
  selected: boolean
  handlers: ReturnType<typeof useContextMenuTrigger>['handlers']
  onToggle: () => void
  onEdit: () => void
  onMore: (el: HTMLElement, viaKeyboard: boolean) => void
}

function ProjectRow({ project: x, host, selected, handlers, onToggle, onEdit, onMore }: RowProps) {
  const { t } = useTranslation()
  const lang = useLanguage()
  const sum = servicesSummary(x)
  const ports = x.ports.slice(0, MAX_PORTS)
  const morePorts = x.ports.length - ports.length
  return (
    <tr
      className={selected ? 'sel' : undefined}
      data-uuid={x.uuid}
      {...handlers}
      onClick={(e) => {
        // 행 안의 단추·링크·고르기 상자는 제 일을 한다.
        if (e.target instanceof Element && e.target.closest('button, a, input')) return
        onToggle()
      }}
      onDoubleClick={(e) => {
        if (e.target instanceof Element && e.target.closest('button, a, input')) return
        onEdit()
      }}
    >
      <td className="tight">
        <input
          type="checkbox"
          className="cmgr-check"
          checked={selected}
          aria-label={t('containerManager.projects.select', { name: x.name })}
          onChange={onToggle}
        />
      </td>
      <td className="cmgr-col-name">
        <div className="cmgr-name">
          {x.name}
          {x.build && <span className="badge">{t('containerManager.projects.build')}</span>}
        </div>
        {x.description && <div className="cmgr-sub">{x.description}</div>}
      </td>
      <td>
        <div className="cmgr-states">
          {stateBadges(x).map((b) => (
            <span key={b.kind} className={`cmgr-state${b.level === 'warn' ? ' level-warn' : ''}`}>
              {b.level !== 'none' && <span className={`status-dot ${b.level}`} aria-hidden="true" />}
              {t(`containerManager.state.${b.kind}`, { count: b.count })}
            </span>
          ))}
        </div>
      </td>
      <td>
        {sum.services.length > 0 ? (
          <>
            <div className="cmgr-ellipsis" title={sum.services.join(', ')}>
              {sum.services.join(', ')}
            </div>
            {sum.image && (
              <div className="cmgr-sub cmgr-mono cmgr-ellipsis" title={sum.image}>
                {sum.moreImages > 0
                  ? t('containerManager.projects.moreImages', { image: sum.image, count: sum.moreImages })
                  : sum.image}
              </div>
            )}
          </>
        ) : (
          <span className="cmgr-sub">{t('containerManager.projects.noContainers')}</span>
        )}
      </td>
      <td>
        <div className="cmgr-states">
          {ports.map((port) => {
            const label = portLabel(port)
            const url = portURL(port, host)
            const key = `${port.published}/${port.target}/${port.protocol}`
            return url ? (
              <a key={key} className="cmgr-port" href={url} target="_blank" rel="noreferrer">
                {label}
              </a>
            ) : (
              <span key={key} className="cmgr-sub cmgr-mono">
                {label}
              </span>
            )
          })}
          {morePorts > 0 && <span className="cmgr-sub">{t('containerManager.projects.morePorts', { count: morePorts })}</span>}
        </div>
      </td>
      <td className="cmgr-sub cmgr-nowrap cmgr-col-modified" title={x.fileDate ? formatDateTime(x.fileDate, lang) : undefined}>
        {x.fileDate ? formatTime(x.fileDate, lang) : ''}
      </td>
      <td className="tight">
        <span className="row-actions">
          <button
            type="button"
            className="row-action-button"
            title={t('containerManager.row.edit')}
            aria-label={t('actions.rowLabel', { action: t('containerManager.row.edit'), name: x.name })}
            onClick={onEdit}
          >
            <IconImage name="document-edit-symbolic" size={16} />
          </button>
          <button
            type="button"
            className="row-action-button"
            title={t('containerManager.row.more')}
            aria-label={t('actions.rowLabel', { action: t('containerManager.row.more'), name: x.name })}
            aria-haspopup="menu"
            onClick={(e) => onMore(e.currentTarget, e.detail === 0)}
          >
            <IconImage name="view-more-symbolic" size={16} />
          </button>
        </span>
      </td>
    </tr>
  )
}

// RunningBar는 표 위의 진행 중인 작업 줄이다. compose 작업이면 출력 보기를, 다른 서버 작업이면 끝날 때까지
// 명령을 시작할 수 없다는 안내를 보인다.
function RunningBar({ current, other, onShowJob }: { current: Job | null; other: Job | null; onShowJob: () => void }) {
  const { t } = useTranslation()
  if (current) {
    const progress = stepProgress(current)
    return (
      <div className="cmgr-during" role="status">
        <span className="cmgr-spinner" aria-hidden="true" />
        <span className="cmgr-during-title">{t(composeJobHeading(current))}</span>
        {progress && <span className="cmgr-sub">{t('containerManager.job.step', progress)}</span>}
        {!current.mine && <span className="cmgr-sub">{t('containerManager.during.owner', { owner: current.owner })}</span>}
        <span className="cmgr-spacer" />
        <button type="button" className="addon-button cmgr-small" onClick={onShowJob}>
          {t('containerManager.during.view')}
        </button>
      </div>
    )
  }
  if (other) {
    return (
      <div className="cmgr-during" role="status">
        <span className="cmgr-spinner" aria-hidden="true" />
        <span className="cmgr-during-title">{t('containerManager.during.other', { owner: other.owner })}</span>
      </div>
    )
  }
  return null
}
