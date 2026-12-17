// 이미지 구역 페이지(section.ts, 시안 I1·I2·I3): 도구 막대(새 이미지 받기, 고른 이미지 받기·삭제·상세 정보, 더 보기, 사용으로
// 거르기, 묶기, 찾기)와 이미지마다 한 행. 묶기를 켜면 같은 저장소의 태그를 한 묶음으로, 태그 없는 이미지를 따로 한 묶음으로
// 보인다. 목록은 docker에서 바로 읽어 보이고, OMV가 레지스트리를 확인하는 동안 업데이트 칸은 확인 중이다(imagesData.ts).
import type { ParseKeys, TFunction } from 'i18next'
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError, fetchJobs } from '../../api/client'
import type { ComposeImage, Job } from '../../api/types.gen'
import { useLanguage } from '../../i18n'
import { IconImage } from '../../icons/IconImage'
import type { ContextMenuItem } from '../../shell/contextMenu'
import { useContextMenuStore } from '../../shell/contextMenuStore'
import { useDialogs } from '../../shell/dialogPresets'
import { openWorkbenchRoute } from '../../shell/launchApp'
import { useContextMenuTrigger } from '../../shell/useContextMenuTrigger'
import { Cell, type Column, DataTable } from '../common/DataTable'
import { formatBytes } from '../common/format'
import { formatElapsed } from '../common/jobOutput'
import { refreshCaches, rejectedDetail } from './api'
import { ImageInspectDialog } from './ImageInspectDialog'
import { ImagePruneDialog } from './ImagePruneDialog'
import { ImagePullDialog } from './ImagePullDialog'
import {
  DEFAULT_IMAGE_SORT,
  IMAGE_FILTERS,
  type ImageFilter,
  type ImageGroup,
  type ImageSort,
  type ImageSortKey,
  MAX_PULL_REFS,
  type PruneMode,
  UPDATE_LABELS,
  WORKBENCH_IMAGES_ROUTE,
  groupImages,
  imageKey,
  imageLabel,
  imageListView,
  imageSummary,
  matchFilter,
  matchImage,
  nameParts,
  nextImageSort,
  pruneResult,
  pullRefs,
  removePlan,
  shortDigest,
  shortId,
  sizeIsLowerBound,
  sortImages,
  usersOf,
} from './images'
import { pruneImages, pullImages, removeImage } from './imagesApi'
import { useImageList, useNow } from './imagesData'
import { composeJobHeading } from './jobs'
import { WORKBENCH_SETTINGS_ROUTE } from './projects'
import type { SectionPageProps } from './section'
import { HeaderCheck, RunningBar } from './tableParts'

const FILTER_LABELS: Record<ImageFilter, ParseKeys> = {
  all: 'containerManager.images.filter.all',
  used: 'containerManager.images.filter.used',
  unused: 'containerManager.images.filter.unused',
  updates: 'containerManager.images.filter.updates',
}

// 업데이트 칸의 점 색(상태 점 클래스).
const UPDATE_DOTS: Record<ComposeImage['update'], string | null> = {
  current: 'ok',
  available: null,
  na: null,
  checking: null,
  failed: 'warn',
  timeout: 'warn',
}

// 받기 작업을 이 페이지가 시작했다면 끝날 때 결과를 보인다. users는 받기 전 목록에서 그 이미지를 쓰던 프로젝트다.
interface PullWatch {
  id: string
  users: string[]
}

// 받기 작업이 진행 중인 작업으로 보이지 않을 때 결과를 직접 확인하는 간격과, 작업을 찾지 못하거나 작업 목록을 받지 못해도
// 기다리는 횟수.
const WATCH_FIRST_MS = 1_000
const WATCH_RETRY_MS = 5_000
const WATCH_MISSING_TRIES = 12

interface PullNotice {
  id: string
  state: Job['state']
  users: string[]
}

// startError는 받기 작업을 시작하지 못한 이유의 문구다.
function startError(err: unknown): ParseKeys {
  return err instanceof ApiError && err.code === 'bad_request' ? 'containerManager.images.pullDialog.invalid' : errorKey(err)
}

export function ImagesPage(p: SectionPageProps) {
  const { t } = useTranslation()
  const lang = useLanguage()
  const dialogs = useDialogs()
  const list = useImageList(p.active)
  const data = list.data
  const images = useMemo(() => data?.images ?? [], [data])
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<ImageFilter>('all')
  const [grouped, setGrouped] = useState(false)
  const [sort, setSort] = useState<ImageSort>(DEFAULT_IMAGE_SORT)
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
  const [inspecting, setInspecting] = useState<ComposeImage | null>(null)
  const [pullOpen, setPullOpen] = useState(false)
  const [pullError, setPullError] = useState<ParseKeys | null>(null)
  const [pruneMode, setPruneMode] = useState<PruneMode | null>(null)
  // working은 삭제·모두 지우기·받기 시작을 보내는 중인지다. progress는 지우는 중의 진행(삭제는 몇 번째인지)이다.
  const [working, setWorking] = useState(false)
  const [progress, setProgress] = useState<{ kind: 'remove'; n: number; total: number } | { kind: 'prune' } | null>(null)
  const [watch, setWatch] = useState<PullWatch | null>(null)
  const [notice, setNotice] = useState<PullNotice | null>(null)

  const collator = useMemo(() => new Intl.Collator(lang, { sensitivity: 'base', numeric: true }), [lang])
  const shown = useMemo(
    () => sortImages(images.filter((im) => matchFilter(im, filter) && matchImage(im, query)), sort, collator.compare),
    [images, filter, query, sort, collator],
  )
  const groups = useMemo(() => (grouped ? groupImages(shown) : null), [grouped, shown])
  // 목록에서 사라진 이미지는 고른 것에서 뺀다.
  const selected = useMemo(() => images.filter((im) => picked.has(imageKey(im))), [images, picked])
  const one = selected.length === 1 ? selected[0] : null

  const disconnected = list.status === 'disconnected'

  // 사이드바의 수와 머리글 요약(개수, 크기 합계, 업데이트 수). 목록을 받지 못한 채 요청이 실패했을 때만 지운다(받는 중에는
  // 마지막 값을 남긴다).
  const { onInfo } = p
  useEffect(() => {
    if (!data?.loaded) {
      if (disconnected) onInfo(null)
      return
    }
    const s = imageSummary(images)
    const size = formatBytes(s.size, lang)
    const parts = [
      t('containerManager.images.summary', {
        count: s.count,
        size: s.sizeAtLeast ? t('containerManager.images.sizeAtLeast', { size }) : size,
      }),
    ]
    if (s.updates > 0) parts.push(t('containerManager.images.summaryUpdates', { count: s.updates }))
    onInfo({ count: s.count, summary: parts.join(' · ') })
  }, [data, images, disconnected, onInfo, t, lang])

  // 창의 작업이 끝나 창이 캐시를 비우면(누가 시작했든) 목록을 다시 받는다. 사용 중인지와 이미지가 바뀌었을 수 있다.
  const reloadList = list.reload
  const seenJobEnd = useRef(p.jobEndSeq)
  useEffect(() => {
    if (p.jobEndSeq === seenJobEnd.current) return
    seenJobEnd.current = p.jobEndSeq
    reloadList()
  }, [p.jobEndSeq, reloadList])

  // 이 페이지가 시작한 받기 작업이 끝나면 목록을 새로 받고 결과를 보인다. 창이 진행 중인 작업으로 보이는 동안은 기다리고,
  // 아니면(시작 직후, 끝난 뒤) 작업 목록에서 결과를 직접 확인한다. 창이 보이지 않는 동안은 묻지 않는다.
  const runningId = p.current?.kind === 'image-pull' ? p.current.id : null
  const active = p.active
  useEffect(() => {
    if (!active || !watch || runningId === watch.id) return
    let stopped = false
    let missing = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const check = async () => {
      try {
        const jobs = await fetchJobs()
        if (stopped) return
        const job = [jobs.current, jobs.last, ...jobs.recent].find((j) => j?.id === watch.id)
        if (job && job.state !== 'running') {
          setWatch(null)
          setNotice({ id: job.id, state: job.state, users: watch.users })
          // 창이 이 작업을 보지 못했을 수 있으므로(금방 끝남) 캐시도 여기서 비운다.
          void refreshCaches().then(reloadList)
          return
        }
        if (!job && ++missing >= WATCH_MISSING_TRIES) {
          setWatch(null)
          return
        }
      } catch {
        if (stopped) return
        if (++missing >= WATCH_MISSING_TRIES) {
          setWatch(null)
          return
        }
      }
      timer = setTimeout(() => void check(), WATCH_RETRY_MS)
    }
    timer = setTimeout(() => void check(), WATCH_FIRST_MS)
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [active, watch, runningId, reloadList])

  // 서버 작업이 도는 동안, 연결이 끊긴 동안, 조작을 보내는 동안에는 상태를 바꾸는 조작을 막는다.
  const jobBusy = p.current !== null || p.other !== null
  const opsOff = jobBusy || disconnected || working
  const view = imageListView(data, list.status)

  const toggle = (key: string) =>
    setPicked((s) => {
      const next = new Set(s)
      if (!next.delete(key)) next.add(key)
      return next
    })
  const allShown = shown.length > 0 && shown.every((im) => picked.has(imageKey(im)))
  const someShown = shown.some((im) => picked.has(imageKey(im)))
  const toggleAll = () =>
    setPicked((s) => {
      const next = new Set(s)
      for (const im of shown) {
        if (allShown) next.delete(imageKey(im))
        else next.add(imageKey(im))
      }
      return next
    })

  const refreshList = list.refresh
  const refresh = useCallback(() => {
    void refreshCaches().then(refreshList)
  }, [refreshList])

  // startPull은 이미지 받기 작업을 시작한다. 받기 전 목록에서 그 이미지를 쓰는 프로젝트를 기억해 끝난 뒤 보인다.
  // 시작하지 못하면 그 이유의 문구 키로 끝난다.
  const startPull = async (refs: readonly string[]): Promise<ParseKeys | null> => {
    setWorking(true)
    try {
      const id = await pullImages(refs)
      setWatch({ id, users: usersOf(images, refs) })
      setNotice(null)
      p.onJobStarted(id)
      return null
    } catch (err) {
      return startError(err)
    } finally {
      setWorking(false)
    }
  }
  const pullSelected = (targets: readonly ComposeImage[]) => {
    useContextMenuStore.getState().close()
    const refs = pullRefs(targets)
    if (refs.length === 0) return
    if (refs.length > MAX_PULL_REFS) {
      void dialogs.alert({
        title: t('containerManager.images.pullFailed'),
        message: t('containerManager.images.tooMany', { max: MAX_PULL_REFS }),
      })
      return
    }
    void startPull(refs).then((err) => {
      if (err) void dialogs.alert({ title: t('containerManager.images.pullFailed'), message: t(err) })
    })
  }

  // remove는 고른 이미지를 지운다. 컨테이너가 쓰는 이미지는 확인 대화상자에서 빼고 이름만 보인다. 하나씩 차례로 보내고,
  // 끝나면 목록을 한 번 다시 받는다. docker가 거절한 이미지는 그 출력을 보인다.
  const remove = async (targets: readonly ComposeImage[]) => {
    useContextMenuStore.getState().close()
    const plan = removePlan(targets)
    const inUseNames = plan.inUse.map(imageLabel).join(', ')
    if (plan.targets.length === 0) {
      await dialogs.alert({
        title: t('containerManager.images.remove.nothing'),
        message: t('containerManager.images.remove.inUse', { names: inUseNames }),
      })
      return
    }
    const ok = await dialogs.confirm({
      title:
        plan.targets.length === 1
          ? t('containerManager.images.remove.one', { name: plan.targets[0].label })
          : t('containerManager.images.remove.many', { count: plan.targets.length }),
      message: (
        <>
          {t('containerManager.images.remove.body')}
          {plan.targets.length > 1 && (
            <span className="cmgr-confirm-targets">
              {t('containerManager.images.targets', { names: plan.targets.map((x) => x.label).join(', ') })}
            </span>
          )}
          {plan.inUse.length > 0 && (
            <span className="cmgr-confirm-targets">
              {t('containerManager.images.remove.inUse', { names: inUseNames })}
            </span>
          )}
        </>
      ),
      confirmLabel: t('containerManager.images.remove.action'),
      danger: true,
    })
    if (!ok) return
    setWorking(true)
    const failed: { label: string; output: string }[] = []
    try {
      for (const [i, x] of plan.targets.entries()) {
        setProgress({ kind: 'remove', n: i + 1, total: plan.targets.length })
        try {
          await removeImage(x.target)
        } catch (err) {
          failed.push({ label: x.label, output: rejectedDetail(err) ?? t(errorKey(err)) })
        }
      }
    } finally {
      setWorking(false)
      setProgress(null)
      setPicked(new Set())
      list.reload()
    }
    if (failed.length > 0) {
      await dialogs.alert({
        title: t('containerManager.images.remove.failed', { count: failed.length }),
        message: (
          <pre className="cmgr-reject selectable">{failed.map((f) => `${f.label}\n${f.output.trimEnd()}`).join('\n\n')}</pre>
        ),
      })
    }
  }

  const prune = async (mode: PruneMode) => {
    setPruneMode(null)
    setWorking(true)
    setProgress({ kind: 'prune' })
    let result: { title: string; message: ReactNode }
    // docker 출력의 "deleted:" 줄에는 레이어도 섞이므로 지우기 전 목록의 이미지 id로 이미지만 센다.
    const known = (data?.images ?? []).flatMap((im) => im.ids)
    try {
      const res = await pruneImages(mode)
      const r = pruneResult(res.output, known)
      const space = r.reclaimed ?? '0B'
      result = {
        title: t('containerManager.images.prune.done'),
        message:
          r.deleted === null
            ? t('containerManager.images.prune.doneBodyUncounted', { space })
            : r.deleted > 0
              ? t('containerManager.images.prune.doneBody', { count: r.deleted, space })
              : t('containerManager.images.prune.doneNone'),
      }
    } catch (err) {
      const detail = rejectedDetail(err)
      result = {
        title: t('containerManager.images.prune.failed'),
        message: detail ? <pre className="cmgr-reject selectable">{detail.trimEnd()}</pre> : t(errorKey(err)),
      }
    } finally {
      setWorking(false)
      setProgress(null)
    }
    // 결과 대화상자를 닫기 전에 목록이 바뀌어 있게 먼저 다시 받는다(실패해도 일부를 지웠을 수 있다).
    list.reload()
    await dialogs.alert(result)
  }

  const openProject = (name: string) => {
    useContextMenuStore.getState().close()
    const project = p.projects.find((x) => x.name === name)
    if (project) p.onGo({ kind: 'edit', uuid: project.uuid })
  }

  // 행 하나의 메뉴(우클릭, 행 끝의 더 보기 단추).
  const rowItems = (im: ComposeImage): ContextMenuItem[] => {
    const items: ContextMenuItem[] = [
      {
        kind: 'action',
        id: 'pull',
        labelKey: 'containerManager.images.pull',
        icon: 'download-symbolic',
        detail: im.pullRef ? 'pull' : undefined,
        detailKey: jobBusy ? 'containerManager.command.busy' : !im.pullRef ? 'containerManager.images.cannotPull' : undefined,
        disabled: opsOff || !im.pullRef,
        onSelect: () => pullSelected([im]),
      },
      {
        kind: 'action',
        id: 'inspect',
        labelKey: 'containerManager.containers.inspect',
        icon: 'dialog-information-symbolic',
        detail: 'inspect',
        onSelect: () => {
          useContextMenuStore.getState().close()
          setInspecting(im)
        },
      },
    ]
    const projects = im.projects.filter((name) => p.projects.some((x) => x.name === name))
    if (projects.length > 0) {
      items.push({ kind: 'separator', id: 's-projects' })
      for (const name of projects) {
        items.push({
          kind: 'action',
          id: `project:${name}`,
          labelKey: 'containerManager.images.openProject',
          icon: 'document-edit-symbolic',
          detail: name,
          onSelect: () => openProject(name),
        })
      }
    }
    items.push(
      { kind: 'separator', id: 's-remove' },
      {
        kind: 'action',
        id: 'remove',
        labelKey: 'containerManager.images.remove.menu',
        icon: 'user-trash-symbolic',
        detail: 'rm',
        detailKey: jobBusy ? 'containerManager.command.busy' : im.inUse ? 'containerManager.images.usage.used' : undefined,
        disabled: opsOff || im.inUse,
        onSelect: () => void remove([im]),
      },
    )
    return items
  }
  const rowMenu = useContextMenuTrigger({
    items: (el) => {
      const im = images.find((x) => imageKey(x) === el.dataset.key)
      return im ? rowItems(im) : []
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
        labelKey: 'containerManager.images.prune.menu',
        icon: 'edit-clear-all-symbolic',
        detail: 'image prune',
        disabled: opsOff || !data?.loaded,
        detailKey: jobBusy ? 'containerManager.command.busy' : undefined,
        onSelect: () => setPruneMode('dangling'),
      },
      { kind: 'separator', id: 's1' },
      {
        kind: 'action',
        id: 'refresh',
        labelKey: 'containerManager.images.refresh',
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
          id: 'workbench',
          labelKey: 'containerManager.nav.workbench',
          icon: 'external-link-symbolic',
          onSelect: () => openWorkbenchRoute(WORKBENCH_IMAGES_ROUTE),
        },
      )
    }
    useContextMenuStore.getState().openAt({ x: r.left, y: r.bottom + 4 }, items, viaKeyboard)
  }

  const now = useNow(active && data?.loading === true)
  const loadingFor = data?.loadingSince ? Math.max(0, Math.round((now - Date.parse(data.loadingSince)) / 1000)) : 0
  const loadingText = t(data?.local ? 'containerManager.images.checkingFor' : 'containerManager.images.loadingFor', {
    elapsed: formatElapsed(loadingFor, lang),
  })
  const canPullSelected = pullRefs(selected).length > 0
  const columns: Column<ImageSortKey>[] = [
    {
      id: 'check',
      label: t('containerManager.images.selectAll'),
      header: (
        <HeaderCheck
          checked={allShown}
          indeterminate={someShown && !allShown}
          disabled={shown.length === 0}
          label={t('containerManager.images.selectAll')}
          onChange={toggleAll}
        />
      ),
      width: 40,
      fixed: true,
    },
    { id: 'name', label: t('containerManager.images.columns.image'), sortKey: 'name', flex: true, min: 140 },
    { id: 'usage', label: t('containerManager.images.columns.usage'), sortKey: 'usage', width: 150, min: 72, hideBelow: 536 },
    { id: 'update', label: t('containerManager.images.columns.update'), sortKey: 'update', width: 130, min: 72, hideBelow: 656 },
    { id: 'size', label: t('containerManager.images.columns.size'), sortKey: 'size', align: 'end', width: 100, min: 72 },
    { id: 'created', label: t('containerManager.images.columns.created'), sortKey: 'created', width: 120, min: 72, hideBelow: 776 },
    { id: 'actions', label: t('containerManager.columns.actions'), hideLabel: true, width: 64, fixed: true },
  ]
  const rowProps = (im: ComposeImage) => ({
    image: im,
    selected: picked.has(imageKey(im)),
    handlers: rowMenu.handlers,
    projects: p.projects,
    onToggle: () => toggle(imageKey(im)),
    onProject: openProject,
    onMore: (el: HTMLElement, viaKeyboard: boolean) => {
      const r = el.getBoundingClientRect()
      useContextMenuStore.getState().openAt({ x: r.left, y: r.bottom + 4 }, rowItems(im), viaKeyboard)
    },
  })

  let body: ReactNode
  if (view === 'failed') {
    // 서버는 실패한 받기의 오류를 잠깐 그대로 주므로 새로 고침으로 다시 받기를 시작한다.
    body = (
      <div className="cmgr-empty">
        <IconImage name="dialog-error-symbolic" size={32} />
        <p className="cmgr-empty-title">{t('containerManager.images.loadFailed')}</p>
        <button type="button" className="addon-button" disabled={list.refreshing} onClick={list.refresh}>
          {t('containerManager.inspect.reload')}
        </button>
      </div>
    )
  } else if (view === 'loading') {
    body = (
      <div className="cmgr-empty" role="status">
        <span className="cmgr-spinner" aria-hidden="true" />
        <p className="cmgr-empty-body">{data?.loading ? loadingText : t('containerManager.images.loading')}</p>
      </div>
    )
  } else if (view === 'stopped') {
    body = (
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
    )
  } else if (view === 'empty') {
    body = (
      <div className="cmgr-empty">
        <IconImage name="media-optical-symbolic" size={32} />
        <p className="cmgr-empty-title">{t('containerManager.images.empty')}</p>
        <button type="button" className="addon-button primary" disabled={opsOff} onClick={() => setPullOpen(true)}>
          {t('containerManager.images.pullNew')}
        </button>
      </div>
    )
  } else {
    body = (
      <div className={`cmgr-table-wrap${disconnected ? ' dim' : ''}`}>
        <DataTable id="container-manager.images" className="cmgr-table" columns={columns} sort={sort} onSort={(k) => setSort(nextImageSort(sort, k))}>
          <tbody>
            {groups
              ? groups.map((g) =>
                  g.untagged || g.images.length > 1 ? (
                    <GroupRows
                      key={g.key}
                      group={g}
                      pruneOff={opsOff}
                      onPrune={() => setPruneMode('dangling')}
                      rowProps={rowProps}
                    />
                  ) : (
                    <ImageRow key={g.key} {...rowProps(g.images[0])} />
                  ),
                )
              : shown.map((im) => <ImageRow key={imageKey(im)} {...rowProps(im)} />)}
          </tbody>
        </DataTable>
        {shown.length === 0 && <p className="cmgr-nomatch">{t('containerManager.images.noMatch')}</p>}
      </div>
    )
  }

  return (
    <div className="cmgr-page">
      {disconnected && data?.loaded && (
        <p className="addon-banner cmgr-banner" role="status">
          {t('addonWindow.disconnected')}
        </p>
      )}
      <RunningBar current={p.current} other={p.other} onShowJob={p.onShowJob} />
      {notice && (
        <div className={`cmgr-notice ${notice.state === 'succeeded' ? 'ok' : notice.state === 'failed' ? 'error' : 'warn'}`} role="status">
          <IconImage
            name={notice.state === 'succeeded' ? 'process-completed-symbolic' : notice.state === 'failed' ? 'dialog-error-symbolic' : 'dialog-warning-symbolic'}
            size={16}
          />
          <span className="cmgr-notice-text">{t(composeJobHeading({ kind: 'image-pull', state: notice.state }))}</span>
          {notice.users.map((name) =>
            p.projects.some((x) => x.name === name) ? (
              <button key={name} type="button" className="addon-button cmgr-small" onClick={() => openProject(name)}>
                {t('containerManager.images.openProjectNamed', { name })}
              </button>
            ) : null,
          )}
          <button type="button" className="addon-button cmgr-small" onClick={p.onShowJob}>
            {t('containerManager.during.view')}
          </button>
          <button
            type="button"
            className="cmgr-close"
            title={t('actions.dismiss')}
            aria-label={t('actions.dismiss')}
            onClick={() => setNotice(null)}
          >
            <IconImage name="window-close-symbolic" size={12} />
          </button>
        </div>
      )}
      <div className="cmgr-toolbar" role="toolbar" aria-label={t('containerManager.images.toolbar')}>
        <button
          type="button"
          className="cmgr-tool"
          title={t('containerManager.images.pullNew')}
          aria-label={t('containerManager.images.pullNew')}
          disabled={opsOff || view === 'stopped'}
          onClick={() => setPullOpen(true)}
        >
          <IconImage name="list-add-symbolic" size={16} />
          <span className="cmgr-tool-label">{t('containerManager.images.pullNew')}</span>
        </button>
        <span className="cmgr-sep" />
        <button
          type="button"
          className="cmgr-tool"
          title="docker image pull"
          disabled={opsOff || !canPullSelected}
          onClick={() => pullSelected(selected)}
        >
          <IconImage name="download-symbolic" size={16} />
          <span className="cmgr-tool-label">{t('containerManager.images.pull')}</span>
        </button>
        <button
          type="button"
          className="cmgr-tool"
          title="docker image rm"
          disabled={opsOff || selected.length === 0}
          onClick={() => void remove(selected)}
        >
          <IconImage name="user-trash-symbolic" size={16} />
          <span className="cmgr-tool-label">{t('containerManager.images.remove.menu')}</span>
        </button>
        <button
          type="button"
          className="cmgr-tool"
          title="docker image inspect"
          aria-label={t('containerManager.containers.inspect')}
          disabled={!one}
          onClick={() => one && setInspecting(one)}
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
        {progress ? (
          <span className="cmgr-selcount" role="status">
            <span className="cmgr-spinner small" aria-hidden="true" />
            {progress.kind === 'remove'
              ? t('containerManager.images.removing', { n: progress.n, total: progress.total })
              : t('containerManager.images.pruning')}
          </span>
        ) : (
          selected.length > 0 && (
            <span className="cmgr-selcount">{t('containerManager.projects.selected', { count: selected.length })}</span>
          )
        )}
        {data?.loaded && data.loading && (
          <span className="cmgr-selcount" role="status">
            <span className="cmgr-spinner small" aria-hidden="true" />
            {loadingText}
          </span>
        )}
        <span className="cmgr-spacer" />
        <div className="cmgr-segments" role="group" aria-label={t('containerManager.images.filter.label')}>
          {IMAGE_FILTERS.map((f) => (
            <button key={f} type="button" className="cmgr-segment" aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {t(FILTER_LABELS[f])}
            </button>
          ))}
        </div>
        <button
          type="button"
          className={`cmgr-tool${grouped ? ' pressed' : ''}`}
          title={t('containerManager.images.groupLabel')}
          aria-label={t('containerManager.images.groupLabel')}
          aria-pressed={grouped}
          onClick={() => setGrouped((v) => !v)}
        >
          <IconImage name="view-list-symbolic" size={16} />
          <span className="cmgr-tool-label">{t('containerManager.images.group')}</span>
        </button>
        <label className="cmgr-search">
          <IconImage name="edit-find-symbolic" size={14} />
          <input
            type="search"
            value={query}
            placeholder={t('containerManager.images.searchLabel')}
            aria-label={t('containerManager.images.searchLabel')}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      </div>
      {body}
      <ImagePullDialog
        open={pullOpen}
        busy={opsOff}
        error={pullError}
        onCancel={() => {
          setPullOpen(false)
          setPullError(null)
        }}
        onSubmit={(ref) => {
          setPullError(null)
          void startPull([ref]).then((err) => {
            if (err) setPullError(err)
            else setPullOpen(false)
          })
        }}
      />
      <ImagePruneDialog mode={pruneMode} images={images} onCancel={() => setPruneMode(null)} onConfirm={(m) => void prune(m)} />
      <ImageInspectDialog
        image={inspecting}
        canPull={!opsOff}
        onPull={(im) => {
          setInspecting(null)
          pullSelected([im])
        }}
        onClose={() => setInspecting(null)}
      />
    </div>
  )
}

// errorKey는 조작 요청이 실패한 이유의 문구다.
function errorKey(err: unknown): ParseKeys {
  const code = err instanceof ApiError ? err.code : undefined
  switch (code) {
    case 'job_busy':
      return 'containerManager.error.busy'
    case 'action_busy':
      return 'actions.error.action_busy'
    case 'bad_request':
      return 'containerManager.images.gone'
    case 'action_timeout':
      return 'actions.error.action_timeout'
    case 'compose_rejected':
      return 'actions.error.action_failed'
    case 'omv_error':
    case 'omv_unavailable':
      return 'actions.error.omv_error'
    default:
      return 'actions.error.unknown'
  }
}

interface RowProps {
  image: ComposeImage
  selected: boolean
  handlers: ReturnType<typeof useContextMenuTrigger>['handlers']
  projects: SectionPageProps['projects']
  onToggle: () => void
  onProject: (name: string) => void
  onMore: (el: HTMLElement, viaKeyboard: boolean) => void
  // inGroup이면 묶음 안의 행이다(들여 쓴다).
  inGroup?: boolean
}

// ImageRow는 이미지 한 행이다. 행을 누르면 고르고, 행 끝 단추·우클릭 메뉴로 그 이미지를 다룬다.
function ImageRow({ image: im, selected, handlers, projects, onToggle, onProject, onMore, inGroup = false }: RowProps) {
  const { t } = useTranslation()
  const lang = useLanguage()
  const parts = nameParts(im)
  const key = imageKey(im)
  const label = imageLabel(im)
  const sub = parts.tag
    ? im.ids[0]
      ? t('containerManager.images.subId', { id: shortId(im.ids[0]) })
      : ''
    : im.digests[0]
      ? t('containerManager.images.subDigest', { digest: shortDigest(im.digests[0]) })
      : im.ids.map(shortId).join(', ')
  const dot = UPDATE_DOTS[im.update]
  return (
    <tr
      className={[selected ? 'sel' : '', inGroup ? 'cmgr-img-member' : ''].filter(Boolean).join(' ') || undefined}
      data-key={key}
      {...handlers}
      onClick={(e) => {
        if (e.target instanceof Element && e.target.closest('button, a, input')) return
        onToggle()
      }}
    >
      <Cell col="check">
        <input
          type="checkbox"
          className="cmgr-check"
          checked={selected}
          aria-label={t('containerManager.projects.select', { name: label })}
          onChange={onToggle}
        />
      </Cell>
      <Cell col="name">
        <div className="cmgr-img-name cmgr-ellipsis" title={im.ref || label}>
          {parts.name ? (
            <>
              {parts.prefix && <span className="cmgr-sub">{parts.prefix}</span>}
              <span className="cmgr-name">{parts.name}</span>
            </>
          ) : (
            <span className="cmgr-name">{t('containerManager.images.untagged')}</span>
          )}
          {parts.tag ? (
            <span className="cmgr-img-tag cmgr-mono">{parts.tag}</span>
          ) : (
            parts.name && <span className="cmgr-img-tag none">{t('containerManager.images.noTag')}</span>
          )}
        </div>
        {sub && <div className="cmgr-sub cmgr-mono cmgr-ellipsis">{sub}</div>}
      </Cell>
      <Cell col="usage">
        {!im.inUse ? (
          <span className="cmgr-sub">{t('containerManager.images.usage.unused')}</span>
        ) : im.projects.length === 0 ? (
          <span>{t('containerManager.images.usage.outside')}</span>
        ) : (
          <span className="cmgr-states">
            {im.projects.map((name) =>
              projects.some((x) => x.name === name) ? (
                <button key={name} type="button" className="cmgr-img-project" onClick={() => onProject(name)}>
                  {name}
                </button>
              ) : (
                <span key={name}>{name}</span>
              ),
            )}
          </span>
        )}
      </Cell>
      <Cell col="update">
        {im.update === 'available' ? (
          <span className="badge cmgr-img-update">{t(UPDATE_LABELS.available)}</span>
        ) : (
          <span className={`cmgr-state${dot === 'warn' ? ' level-warn' : ''}`}>
            {dot && <span className={`status-dot ${dot}`} aria-hidden="true" />}
            <span className={dot ? undefined : 'cmgr-sub'}>{t(UPDATE_LABELS[im.update])}</span>
          </span>
        )}
      </Cell>
      <Cell col="size">{sizeText(im.size, sizeIsLowerBound(im), t, lang)}</Cell>
      <Cell col="created">{im.created ? formatDate(im.created, lang) : <span className="cmgr-sub">—</span>}</Cell>
      <Cell col="actions">
        <span className="row-actions">
          <button
            type="button"
            className="row-action-button"
            title={t('containerManager.containers.more')}
            aria-label={t('actions.rowLabel', { action: t('containerManager.containers.more'), name: label })}
            aria-haspopup="menu"
            onClick={(e) => onMore(e.currentTarget, e.detail === 0)}
          >
            <IconImage name="view-more-symbolic" size={16} />
          </button>
        </span>
      </Cell>
    </tr>
  )
}

// GroupRows는 묶음 머리 줄과 그 이미지들이다. 태그 없는 이미지 묶음의 머리 줄에는 모두 지우기 단추가 있다.
function GroupRows(p: {
  group: ImageGroup
  pruneOff: boolean
  onPrune: () => void
  rowProps: (im: ComposeImage) => Omit<RowProps, 'inGroup'>
}) {
  const { t } = useTranslation()
  const lang = useLanguage()
  const g = p.group
  return (
    <>
      <tr className="cmgr-img-group">
        <Cell col="check" />
        <Cell col="name">
          {g.untagged ? (
            <div className="cmgr-img-group-head">
              <span className="cmgr-name">{t('containerManager.images.groupUntagged', { count: g.count })}</span>
              <button type="button" className="addon-button cmgr-small" disabled={p.pruneOff} onClick={p.onPrune}>
                {t('containerManager.images.prune.groupAction')}
              </button>
            </div>
          ) : (
            <div className="cmgr-img-name cmgr-ellipsis" title={g.repository}>
              <span className="cmgr-name">{g.repository}</span>
              <span className="cmgr-img-count cmgr-sub">{t('containerManager.images.groupTags', { count: g.count })}</span>
            </div>
          )}
        </Cell>
        <Cell col="usage">
          {g.inUse ? (
            <span>{g.projects.length > 0 ? g.projects.join(', ') : t('containerManager.images.usage.outside')}</span>
          ) : (
            <span className="cmgr-sub">{t('containerManager.images.usage.unused')}</span>
          )}
        </Cell>
        <Cell col="update">
          {g.updates > 0 && <span className="badge cmgr-img-update">{t('containerManager.images.groupUpdates', { count: g.updates })}</span>}
        </Cell>
        <Cell col="size">{sizeText(g.size, g.sizeAtLeast, t, lang)}</Cell>
        <Cell col="created" />
        <Cell col="actions" />
      </tr>
      {g.images.map((im) => (
        <ImageRow key={imageKey(im)} {...p.rowProps(im)} inGroup />
      ))}
    </>
  )
}

// sizeText는 크기 칸의 문구다. atLeast면 하한으로 보인다(태그 없는 이미지를 합친 행).
function sizeText(size: number, atLeast: boolean, t: TFunction, lang: string): string {
  const s = formatBytes(size, lang)
  return atLeast ? t('containerManager.images.sizeAtLeast', { size: s }) : s
}

// formatDate는 만든 날짜다(시각은 상세 정보에서 본다).
function formatDate(iso: string, lang: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return new Intl.DateTimeFormat(lang, { dateStyle: 'medium' }).format(d)
}
