// 컨테이너 관리자 창(시안 A1: 왼쪽 사이드바와 프로젝트 표, K1: 컨테이너 표). 프로젝트 표·컨테이너 표·이미지·네트워크·볼륨
// 구역·전역 환경 변수는 사이드바 틀 안에, 편집기와 작업 보기는 창 전체에 그린다. 작업 보기는 지금 화면 위에 겹쳐 그려 편집
// 중이던 내용이 사라지지 않게 한다. 이미지·네트워크·볼륨 구역은 자기 목록·조작을 스스로 가진다(section.ts).
import type { ParseKeys } from 'i18next'
import { Fragment, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError } from '../../api/client'
import type { ComposeContainerInfo, ComposeProject, Job } from '../../api/types.gen'
import { IconImage } from '../../icons/IconImage'
import type { IconName } from '../../icons/resolver'
import { refreshNotifications } from '../../notifications/useNotifications'
import { SidebarLayout } from '../../shell/SidebarLayout'
import { useDialogs } from '../../shell/dialogPresets'
import { openWorkbenchRoute } from '../../shell/launchApp'
import { useCapabilitiesStore } from '../capabilities'
import { useJobOutput, useJobs, useKeepAlive } from '../common/useJobs'
import type { WindowViewProps } from '../types'
import { ContainersPage } from './ContainersPage'
import { EditorPage } from './EditorPage'
import { GlobalEnvPage } from './GlobalEnvPage'
import { ImagesPage } from './ImagesPage'
import { InspectDialog } from './InspectDialog'
import { JobPage } from './JobPage'
import { NetworksPage } from './NetworksPage'
import { NewProjectDialog } from './NewProjectDialog'
import { OutputDialog, type OutputRequest } from './OutputDialog'
import { ProjectsPage } from './ProjectsPage'
import { VolumesPage } from './VolumesPage'
import { deleteProject, importProject, pruneContainers, refreshCaches, startCommand } from './api'
import { type ContainerCommand, type ContainerSort, DEFAULT_CONTAINER_SORT, countUp, pruneResult } from './containers'
import { type ComposeCommand, latestEndedManagerJob, managerJobs, pickManagerJob } from './jobs'
import { COMMAND_LABELS, CONFIRMS, CONTAINER_COMMAND_LABELS, CONTAINER_CONFIRMS, type StartError } from './labels'
import { useContainerManagerNav } from './nav'
import { DEFAULT_PROJECT_SORT, type ProjectSort, WORKBENCH_FILES_ROUTE } from './projects'
import { type SectionInfo, type SectionKind, type SectionPageProps, type SectionTarget } from './section'
import { useContainerList, useContainerOps, useContainerStats } from './useContainers'
import { useProjects } from './useProjects'

// 사이드바를 덮어 여는 배치로 바꾸는 창 너비.
const NARROW_WIDTH = 720

// Base는 작업 보기 아래에 있는 화면이다.
type Base =
  | { kind: 'projects' }
  | { kind: 'containers' }
  | { kind: SectionKind }
  | { kind: 'global-env' }
  | { kind: 'edit'; uuid: string }
  | { kind: 'new'; name: string; description: string }

// 구역 페이지로 그리는 사이드바 구역(section.ts)의 아이콘과 제목.
const SECTIONS = [
  { kind: 'images', icon: 'media-optical-symbolic', key: 'containerManager.nav.images' },
  { kind: 'networks', icon: 'network-wired-symbolic', key: 'containerManager.nav.networks' },
  { kind: 'volumes', icon: 'drive-harddisk-symbolic', key: 'containerManager.nav.volumes' },
] as const satisfies readonly { kind: SectionKind; icon: IconName; key: string }[]

// 구역 페이지 컴포넌트.
const SECTION_PAGES: Record<SectionKind, (p: SectionPageProps) => ReactNode> = {
  images: ImagesPage,
  networks: NetworksPage,
  volumes: VolumesPage,
}

function isSection(kind: Base['kind']): kind is SectionKind {
  return SECTIONS.some((s) => s.kind === kind)
}

// jobBackTarget은 작업 보기를 닫으면 갈 화면이다. 이미지 받기 작업은 아래 화면이 목록 화면(프로젝트, 컨테이너, 구역)이면
// 이미지 보기로 간다(알림에서 열었으면 아래 화면이 다른 곳일 수 있다). 그 밖에는(편집기·새 프로젝트·전역 환경 변수 위,
// 방금 시작해 아직 목록에 없는 동안, compose 작업) 아래 화면으로 돌아간다. 작업 보기를 겹쳐 그린 것은 편집 중인 내용을
// 지키기 위해서다.
function jobBackTarget(job: Job | null, base: Base['kind']): Base['kind'] {
  return job?.kind === 'image-pull' && isListBase(base) ? 'images' : base
}

// BACK_LABELS는 작업 보기의 돌아가기 단추에 적는 화면 이름이다.
const BACK_LABELS: Record<Base['kind'], ParseKeys> = {
  projects: 'containerManager.nav.projects',
  containers: 'containerManager.nav.containers',
  images: 'containerManager.nav.images',
  networks: 'containerManager.nav.networks',
  volumes: 'containerManager.nav.volumes',
  'global-env': 'containerManager.nav.globalEnv',
  edit: 'containerManager.job.backEditor',
  new: 'containerManager.job.backEditor',
}

// isListBase는 목록 화면(프로젝트, 컨테이너, 구역)인지다. 편집기·새 프로젝트·전역 환경 변수는 저장하지 않은 변경이 있을 수 있다.
function isListBase(kind: Base['kind']): boolean {
  return kind === 'projects' || kind === 'containers' || isSection(kind)
}

export function ContainerManagerWindow({ active }: WindowViewProps) {
  const { t } = useTranslation()
  const dialogs = useDialogs()
  const projects = useProjects(active)
  const jobsData = useJobs(active)
  // current는 이 창의 작업(compose 명령, 이미지 받기), other는 다른 앱의 작업이다.
  const { current, other } = managerJobs(jobsData.jobs)
  const workbench = useCapabilitiesStore((s) => Boolean(s.caps?.workbenchUrl))

  // 알림의 출력 보기·백그라운드 작업의 열기는 작업 보기로, 컨테이너 앱의 연결 단추는 컨테이너 보기로 연다.
  const nav = useContainerManagerNav()
  const [base, setBase] = useState<Base>(nav.seq > 0 && nav.section ? { kind: nav.section } : { kind: 'projects' })
  // 표의 정렬. 표 페이지는 편집기로 갈 때 사라지므로 창이 가진다(창을 닫으면 기본 정렬로 돌아간다).
  const [sort, setSort] = useState<ProjectSort>(DEFAULT_PROJECT_SORT)
  const [containerSort, setContainerSort] = useState<ContainerSort>(DEFAULT_CONTAINER_SORT)
  // 컨테이너 목록·CPU·메모리는 컨테이너 보기가 보일 때만 받는다(OMV가 프로젝트마다 docker 명령을 실행한다).
  const containersShown = active && base.kind === 'containers'
  const containers = useContainerList(containersShown)
  // CPU·메모리 실시간 갱신. 창마다 켜진 채로 열고 저장하지 않는다(끄면 OMV가 캐시해 둔 값을 받는다). 창이 좁아
  // CPU·메모리 열이 숨은 동안에는 CPU·메모리를 받지 않는다.
  const [liveStats, setLiveStats] = useState(true)
  const [statsShown, setStatsShown] = useState(true)
  const stats = useContainerStats(containersShown && statsShown, liveStats)
  // 지금 화면에 저장하지 않은 변경이 있는지. 화면이 알린다(편집기, 전역 환경 변수).
  const dirtyRef = useRef(false)
  // 구역 페이지가 알린 사이드바의 수와 머리글 요약. 구역을 떠나도 사이드바의 수는 남긴다.
  const [sectionInfo, setSectionInfo] = useState<Partial<Record<SectionKind, SectionInfo | null>>>({})
  const setDirty = useCallback((dirty: boolean) => {
    dirtyRef.current = dirty
  }, [])

  const [showJob, setShowJob] = useState(nav.seq > 0 && nav.section === null)
  const [jobId, setJobId] = useState<string | null>(nav.jobId)
  // started는 이 창에서 방금 시작해 아직 작업 목록에 없는 작업이다(작업 보기가 이전 작업을 잠깐 보이지 않게).
  const [started, setStarted] = useState<string | null>(null)
  const [navSeq, setNavSeq] = useState(nav.seq)
  // 구역 요청은 아래 effect가 leave(저장하지 않은 변경 확인)를 거쳐 연다.
  if (nav.seq !== navSeq) {
    setNavSeq(nav.seq)
    if (nav.section) {
      setShowJob(false)
    } else {
      setJobId(nav.jobId)
      setStarted(null)
      setShowJob(true)
    }
  }
  const job = pickManagerJob(jobsData.jobs, jobId)
  const pending = started !== null && job?.id !== started
  if (started !== null && job?.id === started) setStarted(null)
  // 작업 보기가 그리는 작업. 방금 시작한 작업이 목록에 오기 전에는 이전 작업 대신 시작하는 중을 그린다.
  const shownJob = pending ? null : job

  // 진행 중이던 작업이 끝나면 프로젝트 목록을 다시 받는다. 컨테이너 목록은 OMV 캐시를 비운 뒤 다시 받는다(compose 명령은
  // 컨테이너 목록 캐시를 지우지 않는다). 캐시를 비운 뒤 jobEndSeq를 올려 구역 페이지도 다시 받게 한다. 가장 최근에 끝난
  // 작업이 바뀐 것도 끝난 것으로 본다. 작업 목록을 받는 사이(한가할 때 30초)에 시작해 끝난 짧은 작업(다른 탭이나 다른
  // 관리자가 시작한 작업)은 진행 중으로 보이지 않기 때문이다. 처음 받은 값은 기준으로만 둔다.
  const currentId = current?.id ?? null
  const lastEnded = latestEndedManagerJob(jobsData.jobs)
  const [seenJobs, setSeenJobs] = useState<{ current: string | null; ended: string | null | undefined }>({
    current: null,
    ended: undefined,
  })
  const [jobEnded, setJobEnded] = useState(0)
  const [jobEndSeq, setJobEndSeq] = useState(0)
  const endedKnown = jobsData.jobs !== null
  if (currentId !== seenJobs.current || (endedKnown && lastEnded !== seenJobs.ended)) {
    const stopped = seenJobs.current !== null && currentId === null
    const newlyEnded = endedKnown && seenJobs.ended !== undefined && lastEnded !== seenJobs.ended
    if (stopped || newlyEnded) {
      projects.refresh()
      setJobEnded((n) => n + 1)
    }
    setSeenJobs({ current: currentId, ended: endedKnown ? lastEnded : seenJobs.ended })
  }
  const refreshContainers = () =>
    refreshCaches().then(() => {
      containers.refresh()
      stats.refresh()
      projects.refresh()
    })
  // effect는 작업이 끝난 때만 부르므로 마지막에 그린 함수를 ref로 읽는다.
  const refreshRef = useRef(refreshContainers)
  useLayoutEffect(() => {
    refreshRef.current = refreshContainers
  })
  useEffect(() => {
    if (jobEnded > 0) void refreshRef.current().then(() => setJobEndSeq((n) => n + 1))
  }, [jobEnded])
  const output = useJobOutput(showJob ? shownJob : null, active, jobsData.refresh)
  // 창이 보일 때만 세션을 유지한다(packages 창과 같다).
  useKeepAlive(active && current !== null)

  // 명령 시작. starting은 요청을 보낸 뒤 응답을 기다리는 동안이다.
  const [starting, setStarting] = useState(false)
  const [startError, setStartError] = useState<StartError | null>(null)
  const busy = current !== null || other !== null || starting

  const start = useCallback(
    async (cmd: ComposeCommand, targets: readonly Pick<ComposeProject, 'uuid' | 'name'>[], skipConfirm = false) => {
      if (targets.length === 0) return false
      const confirm = CONFIRMS[cmd]
      if (!skipConfirm && confirm) {
        const ok = await dialogs.confirm({
          title: t(targets.length === 1 ? confirm.one : confirm.many, { count: targets.length, name: targets[0].name }),
          message: (
            <>
              {t(confirm.body)}
              {targets.length > 1 && (
                <span className="cmgr-confirm-targets">
                  {t('containerManager.confirm.targets', { names: targets.map((p) => p.name).join(', ') })}
                </span>
              )}
            </>
          ),
          confirmLabel: t(COMMAND_LABELS[cmd]),
          danger: confirm.danger,
        })
        if (!ok) return false
      }
      setStarting(true)
      setStartError(null)
      try {
        const id = await startCommand(
          cmd,
          targets.map((p) => p.uuid),
        )
        setJobId(id)
        setStarted(id)
        setShowJob(true)
        return true
      } catch (err) {
        setStartError(startErrorOf(err))
        return false
      } finally {
        setStarting(false)
        jobsData.refresh()
        refreshNotifications()
      }
    },
    [dialogs, t, jobsData],
  )

  // 컨테이너 조작. 조작이 모두 끝나면 OMV 캐시는 백엔드가 비웠으므로 목록만 바로 다시 받는다.
  const ops = useContainerOps(() => {
    containers.refresh()
    stats.refresh()
    projects.refresh()
  })
  const { settle } = ops
  const containerList = containers.data?.containers
  useEffect(() => {
    if (containerList) settle(containerList)
  }, [containerList, settle])

  const runContainers = useCallback(
    async (cmd: ContainerCommand, targets: readonly ComposeContainerInfo[]) => {
      if (targets.length === 0) return
      const confirm = CONTAINER_CONFIRMS[cmd]
      if (confirm) {
        const ok = await dialogs.confirm({
          title: t(targets.length === 1 ? confirm.one : confirm.many, { count: targets.length, name: targets[0].name }),
          message: (
            <>
              {t(confirm.body)}
              {targets.length > 1 && (
                <span className="cmgr-confirm-targets">
                  {t('containerManager.containers.confirm.targets', { names: targets.map((c) => c.name).join(', ') })}
                </span>
              )}
            </>
          ),
          confirmLabel: t(CONTAINER_COMMAND_LABELS[cmd]),
          danger: confirm.danger,
        })
        if (!ok) return
      }
      ops.run(
        cmd,
        targets.map((c) => c.name),
      )
    },
    [dialogs, t, ops],
  )

  // 정지된 컨테이너 모두 지우기. 결과(지운 수, 되찾은 공간)를 알린다.
  const prune = useCallback(async () => {
    const ok = await dialogs.confirm({
      title: t('containerManager.containers.confirm.prune.title'),
      message: t('containerManager.containers.confirm.prune.body'),
      confirmLabel: t('containerManager.containers.confirm.prune.action'),
      danger: true,
    })
    if (!ok) return
    let result: { title: string; message: string }
    try {
      const res = pruneResult((await pruneContainers()).output)
      result = {
        title: t('containerManager.containers.pruneDone.title'),
        message:
          res.count > 0
            ? t('containerManager.containers.pruneDone.body', { count: res.count, space: res.reclaimed ?? '0B' })
            : t('containerManager.containers.pruneDone.none'),
      }
    } catch (err) {
      result = { title: t('containerManager.containers.pruneFailed'), message: t(errorMessageKey(err)) }
    }
    // 결과 대화상자를 닫기 전에 목록이 바뀌어 있게 먼저 다시 받는다(실패해도 일부를 지웠을 수 있다).
    containers.refresh()
    stats.refresh()
    projects.refresh()
    await dialogs.alert(result)
  }, [dialogs, t, containers, stats, projects])

  // 다른 화면으로 가기 전에 저장하지 않은 변경을 버릴지 묻는다.
  const leave = useCallback(
    async (next: Base) => {
      if (dirtyRef.current) {
        const ok = await dialogs.confirm({
          title: t('containerManager.leave.title'),
          message: t('containerManager.leave.body'),
          confirmLabel: t('containerManager.leave.action'),
          danger: true,
        })
        if (!ok) return
      }
      dirtyRef.current = false
      setBase(next)
    },
    [dialogs, t],
  )

  // 구역 요청(컨테이너 앱의 연결 단추)을 연다. 편집 중이면 버릴지 먼저 묻는다. 창을 열 때의 요청은 처음 화면이 이미
  // 그 구역이다.
  const handledSection = useRef(nav.seq)
  const { seq: navSeqNow, section: navSection } = nav
  useEffect(() => {
    if (!navSection || handledSection.current === navSeqNow) return
    handledSection.current = navSeqNow
    void leave({ kind: navSection })
  }, [navSeqNow, navSection, leave])

  // 출력 대화상자(파일 검사, 컨테이너 목록, 로그), 컨테이너 상세 정보, 새 프로젝트 대화상자.
  const [outputReq, setOutputReq] = useState<OutputRequest | null>(null)
  const [inspectName, setInspectName] = useState<string | null>(null)
  const [newOpen, setNewOpen] = useState(false)

  const remove = useCallback(
    async (p: ComposeProject) => {
      const ok = await dialogs.confirm({
        title: t('containerManager.confirm.delete.title', { name: p.name }),
        message: t('containerManager.confirm.delete.body'),
        confirmLabel: t('containerManager.confirm.delete.action'),
        danger: true,
      })
      if (!ok) return
      try {
        await deleteProject(p.uuid)
      } catch (err) {
        // 지웠지만 OMV가 적용하지 못했으면 지운 것은 그대로이고 적용 대기만 남는다.
        const notApplied = err instanceof ApiError && err.code === 'compose_not_applied'
        await dialogs.alert({
          title: notApplied
            ? t('containerManager.error.deletedNotApplied', { name: p.name })
            : t('containerManager.error.deleteFailed', { name: p.name }),
          message: t(notApplied ? 'containerManager.error.notApplied' : errorMessageKey(err)),
        })
      } finally {
        projects.refresh()
      }
    },
    [dialogs, t, projects],
  )

  const reimport = useCallback(
    async (p: ComposeProject) => {
      const ok = await dialogs.confirm({
        title: t('containerManager.confirm.import.title', { name: p.name }),
        message: t('containerManager.confirm.import.body'),
        confirmLabel: t('containerManager.confirm.import.action'),
      })
      if (!ok) return
      try {
        await importProject(p.uuid)
      } catch (err) {
        await dialogs.alert({ title: t('containerManager.error.importFailed', { name: p.name }), message: t(errorMessageKey(err)) })
      } finally {
        projects.refresh()
      }
    },
    [dialogs, t, projects],
  )

  const data = projects.data
  const list = data?.projects ?? []
  const editing = base.kind === 'edit' ? list.find((p) => p.uuid === base.uuid) ?? null : null

  const navItem = (kind: 'projects' | 'containers' | SectionKind | 'global-env', icon: IconName, label: string, extra?: ReactNode) => (
    <button
      type="button"
      className="sidebar-nav-item"
      aria-current={base.kind === kind ? 'page' : undefined}
      onClick={() => {
        if (base.kind !== kind) void leave({ kind })
      }}
    >
      <IconImage name={icon} size={16} />
      <span>{label}</span>
      {extra}
    </button>
  )

  const sidebarNav = (
    <>
      {navItem(
        'projects',
        'package-x-generic-symbolic',
        t('containerManager.nav.projects'),
        data && <span className="cmgr-count">{list.length}</span>,
      )}
      {navItem(
        'containers',
        'view-app-grid-symbolic',
        t('containerManager.nav.containers'),
        containers.data && <span className="cmgr-count">{containers.data.containers.length}</span>,
      )}
      {SECTIONS.map((s) => {
        const info = sectionInfo[s.kind]
        return (
          <Fragment key={s.kind}>
            {navItem(s.kind, s.icon, t(s.key), info && <span className="cmgr-count">{info.count}</span>)}
          </Fragment>
        )
      })}
      <div className="cmgr-nav-sep" role="separator" />
      {navItem('global-env', 'document-properties-symbolic', t('containerManager.nav.globalEnv'))}
      <div className="cmgr-nav-spacer" />
      {workbench && (
        <button type="button" className="sidebar-nav-item cmgr-nav-link" onClick={() => openWorkbenchRoute(WORKBENCH_FILES_ROUTE)}>
          <IconImage name="external-link-symbolic" size={16} />
          <span>{t('containerManager.nav.workbench')}</span>
        </button>
      )}
    </>
  )

  // 구역 페이지. 구역마다 key를 달리해 구역을 바꾸면 페이지 상태(고른 것, 찾기)를 버린다. 구역이 effect에서 부를 수 있게
  // 알림 함수는 바뀌지 않는 값으로 주고, 같은 값이면 상태를 바꾸지 않는다.
  const onSectionInfo = useMemo(() => {
    const set = (kind: SectionKind) => (info: SectionInfo | null) =>
      setSectionInfo((m) => (sameInfo(m[kind], info) ? m : { ...m, [kind]: info }))
    return { images: set('images'), networks: set('networks'), volumes: set('volumes') } satisfies Record<
      SectionKind,
      (info: SectionInfo | null) => void
    >
  }, [])
  const refreshJobs = jobsData.refresh
  const onSectionJob = useCallback(
    (id: string) => {
      setJobId(id)
      setStarted(id)
      setShowJob(true)
      refreshJobs()
      refreshNotifications()
    },
    [refreshJobs],
  )
  const onSectionShowJob = useCallback(() => {
    setJobId(currentId)
    setShowJob(true)
  }, [currentId])
  const onSectionGo = useCallback((target: SectionTarget) => void leave(target), [leave])
  const renderSection = (kind: SectionKind) => {
    const Page = SECTION_PAGES[kind]
    return (
      <Page
        key={kind}
        active={active}
        current={current}
        other={other}
        workbench={workbench}
        projects={list}
        jobEndSeq={jobEndSeq}
        onInfo={onSectionInfo[kind]}
        onJobStarted={onSectionJob}
        onShowJob={onSectionShowJob}
        onGo={onSectionGo}
      />
    )
  }

  let page: ReactNode
  if (base.kind === 'edit' || base.kind === 'new') {
    page = (
      <EditorPage
        key={base.kind === 'edit' ? base.uuid : `new:${base.name}`}
        mode={base}
        project={editing}
        busy={busy}
        onDirty={setDirty}
        onBack={() => void leave({ kind: 'projects' })}
        onCreated={(uuid) => {
          dirtyRef.current = false
          setBase({ kind: 'edit', uuid })
          projects.refresh()
        }}
        onSaved={() => projects.refresh()}
        onUp={(target) => start('up', [target], true)}
        onCheck={(target) => setOutputReq({ kind: 'check', uuid: target.uuid, name: target.name })}
      />
    )
  } else {
    const projectsPage = base.kind === 'projects'
    const containersPage = base.kind === 'containers'
    const sectionKind = isSection(base.kind) ? base.kind : null
    const section = sectionKind ? SECTIONS.find((s) => s.kind === sectionKind) : undefined
    const summary =
      containersPage && containers.data
        ? { count: containers.data.containers.length, running: countUp(containers.data.containers) }
        : null
    const sectionSummary = sectionKind ? sectionInfo[sectionKind]?.summary : null
    page = (
      <SidebarLayout
        className="cmgr-window"
        narrowWidth={NARROW_WIDTH}
        navLabel={t('containerManager.nav.label')}
        nav={sidebarNav}
        header={
          <>
            <h2 className="sidebar-title">
              {t(
                projectsPage
                  ? 'containerManager.nav.projects'
                  : containersPage
                    ? 'containerManager.nav.containers'
                    : section
                      ? section.key
                      : 'containerManager.nav.globalEnv',
              )}
            </h2>
            {projectsPage && data?.configured && (
              <span className="cmgr-sub">{t('containerManager.projects.summary', { count: list.length })}</span>
            )}
            {summary && (
              <span className="cmgr-sub">
                {t('containerManager.containers.summary', { count: summary.count, running: summary.running })}
              </span>
            )}
            {sectionSummary && <span className="cmgr-sub">{sectionSummary}</span>}
          </>
        }
      >
        {projectsPage ? (
          <ProjectsPage
            data={data}
            disconnected={projects.status === 'disconnected'}
            refreshing={projects.refreshing}
            current={current}
            other={other}
            busy={busy}
            startError={startError}
            workbench={workbench}
            sort={sort}
            onSort={setSort}
            onDismissError={() => setStartError(null)}
            onRefresh={projects.refresh}
            onNew={() => setNewOpen(true)}
            onEdit={(p) => setBase({ kind: 'edit', uuid: p.uuid })}
            onCommand={(cmd, targets) => void start(cmd, targets)}
            onOutput={(kind, p) => setOutputReq({ kind, uuid: p.uuid, name: p.name })}
            onDelete={(p) => void remove(p)}
            onImport={(p) => void reimport(p)}
            onShowJob={() => {
              setJobId(current?.id ?? null)
              setShowJob(true)
            }}
          />
        ) : containersPage ? (
          <ContainersPage
            data={containers.data}
            stats={stats.data}
            statsStatus={stats.status}
            liveStats={liveStats}
            onToggleLiveStats={() => setLiveStats((v) => !v)}
            onStatsShown={setStatsShown}
            disconnected={containers.status === 'disconnected'}
            refreshing={containers.refreshing}
            current={current}
            other={other}
            ops={ops}
            projects={list}
            workbench={workbench}
            sort={containerSort}
            onSort={setContainerSort}
            onRefresh={refreshContainers}
            onStatsRetry={stats.refresh}
            onCommand={(cmd, targets) => void runContainers(cmd, targets)}
            onLogs={(c) => setOutputReq({ kind: 'container-logs', uuid: c.name, name: c.name })}
            onInspect={(c) => setInspectName(c.name)}
            onPrune={() => void prune()}
            onEditProject={(p) => void leave({ kind: 'edit', uuid: p.uuid })}
            onGoProjects={() => setBase({ kind: 'projects' })}
            onShowJob={() => {
              setJobId(current?.id ?? null)
              setShowJob(true)
            }}
          />
        ) : sectionKind ? (
          renderSection(sectionKind)
        ) : (
          <GlobalEnvPage onDirty={setDirty} />
        )}
      </SidebarLayout>
    )
  }

  return (
    <div className="cmgr-root">
      <div className="cmgr-base" hidden={showJob}>
        {page}
      </div>
      {showJob && (
        <JobPage
          job={shownJob}
          pending={pending}
          output={output.output}
          waiting={output.waiting}
          projects={list}
          backLabel={BACK_LABELS[jobBackTarget(shownJob, base.kind)]}
          onBack={() => {
            setShowJob(false)
            if (jobBackTarget(shownJob, base.kind) === 'images' && base.kind !== 'images') void leave({ kind: 'images' })
          }}
          onEdit={(p) => {
            setShowJob(false)
            if (base.kind === 'edit' && base.uuid === p.uuid) return
            void leave({ kind: 'edit', uuid: p.uuid })
          }}
        />
      )}
      <NewProjectDialog
        open={newOpen}
        projects={list}
        onCancel={() => setNewOpen(false)}
        onSubmit={(name, description) => {
          setNewOpen(false)
          setBase({ kind: 'new', name, description })
        }}
      />
      <OutputDialog request={outputReq} onClose={() => setOutputReq(null)} />
      <InspectDialog name={inspectName} onClose={() => setInspectName(null)} />
    </div>
  )
}

// sameInfo는 구역이 알린 두 값이 같은지다.
function sameInfo(a: SectionInfo | null | undefined, b: SectionInfo | null): boolean {
  if (!a || !b) return (a ?? null) === b
  return a.count === b.count && a.summary === b.summary
}

// startErrorOf는 시작 실패의 종류다. 서버 작업이 돌고 있거나(job_busy) 빈 대상을 쓰는 다른 조작이 잠금을 쥐고 있으면
// (action_busy) 끝난 뒤에 다시 하라고 안내한다.
function startErrorOf(err: unknown): StartError {
  return err instanceof ApiError && (err.code === 'job_busy' || err.code === 'action_busy') ? 'busy' : 'failed'
}

// errorMessageKey는 조작 실패의 안내 문구다.
function errorMessageKey(err: unknown) {
  const code = err instanceof ApiError ? err.code : undefined
  switch (code) {
    case 'job_busy':
      return 'containerManager.error.busy' as const
    case 'config_dirty':
      return 'actions.error.config_dirty' as const
    case 'action_timeout':
      return 'actions.error.action_timeout' as const
    case 'omv_error':
    case 'omv_unavailable':
      return 'actions.error.omv_error' as const
    default:
      return 'actions.error.unknown' as const
  }
}
