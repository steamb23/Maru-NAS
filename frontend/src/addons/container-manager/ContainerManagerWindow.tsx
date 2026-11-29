// 컨테이너 관리자 창(시안 A1: 왼쪽 사이드바와 프로젝트 표). 프로젝트 표·전역 환경 변수는 사이드바 틀 안에, 편집기와
// 작업 보기는 창 전체에 그린다. 작업 보기는 지금 화면 위에 겹쳐 그려 편집 중이던 내용이 사라지지 않게 한다.
import { type ReactNode, useCallback, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError } from '../../api/client'
import type { ComposeProject } from '../../api/types.gen'
import { IconImage } from '../../icons/IconImage'
import type { IconName } from '../../icons/resolver'
import { refreshNotifications } from '../../notifications/useNotifications'
import { SidebarLayout } from '../../shell/SidebarLayout'
import { useDialogs } from '../../shell/dialogPresets'
import { openWorkbenchRoute } from '../../shell/launchApp'
import { useCapabilitiesStore } from '../capabilities'
import { useJobOutput, useJobs, useKeepAlive } from '../common/useJobs'
import type { WindowViewProps } from '../types'
import { EditorPage } from './EditorPage'
import { GlobalEnvPage } from './GlobalEnvPage'
import { JobPage } from './JobPage'
import { NewProjectDialog } from './NewProjectDialog'
import { OutputDialog, type OutputRequest } from './OutputDialog'
import { ProjectsPage } from './ProjectsPage'
import { deleteProject, importProject, startCommand } from './api'
import type { ComposeCommand } from './jobs'
import { COMMAND_LABELS, CONFIRMS, type StartError } from './labels'
import { useContainerManagerNav } from './nav'
import { DEFAULT_PROJECT_SORT, type ProjectSort, WORKBENCH_FILES_ROUTE, composeJobs, pickComposeJob } from './projects'
import { useProjects } from './useProjects'

// 사이드바를 덮어 여는 배치로 바꾸는 창 너비.
const NARROW_WIDTH = 720

// Base는 작업 보기 아래에 있는 화면이다.
type Base =
  | { kind: 'projects' }
  | { kind: 'global-env' }
  | { kind: 'edit'; uuid: string }
  | { kind: 'new'; name: string; description: string }

// 사이드바의 다음 단계 구역. 아직 화면이 없어 고를 수 없다.
const SOON = [
  { id: 'containers', icon: 'view-app-grid-symbolic', key: 'containerManager.nav.containers' },
  { id: 'images', icon: 'media-optical-symbolic', key: 'containerManager.nav.images' },
  { id: 'networks', icon: 'network-wired-symbolic', key: 'containerManager.nav.networks' },
  { id: 'volumes', icon: 'drive-harddisk-symbolic', key: 'containerManager.nav.volumes' },
] as const

export function ContainerManagerWindow({ active }: WindowViewProps) {
  const { t } = useTranslation()
  const dialogs = useDialogs()
  const projects = useProjects(active)
  const jobsData = useJobs(active)
  const { current, other } = composeJobs(jobsData.jobs)
  const workbench = useCapabilitiesStore((s) => Boolean(s.caps?.workbenchUrl))

  const [base, setBase] = useState<Base>({ kind: 'projects' })
  // 프로젝트 표의 정렬. 표 페이지는 편집기로 갈 때 사라지므로 창이 가진다(창을 닫으면 기본 정렬로 돌아간다).
  const [sort, setSort] = useState<ProjectSort>(DEFAULT_PROJECT_SORT)
  // 지금 화면에 저장하지 않은 변경이 있는지. 화면이 알린다(편집기, 전역 환경 변수).
  const dirtyRef = useRef(false)
  const setDirty = useCallback((dirty: boolean) => {
    dirtyRef.current = dirty
  }, [])

  // 알림의 출력 보기·백그라운드 작업의 열기는 작업 보기로 연다.
  const nav = useContainerManagerNav()
  const [showJob, setShowJob] = useState(nav.seq > 0)
  const [jobId, setJobId] = useState<string | null>(nav.jobId)
  // started는 이 창에서 방금 시작해 아직 작업 목록에 없는 작업이다(작업 보기가 이전 작업을 잠깐 보이지 않게).
  const [started, setStarted] = useState<string | null>(null)
  const [navSeq, setNavSeq] = useState(nav.seq)
  if (nav.seq !== navSeq) {
    setNavSeq(nav.seq)
    setJobId(nav.jobId)
    setStarted(null)
    setShowJob(true)
  }
  const job = pickComposeJob(jobsData.jobs, jobId)
  const pending = started !== null && job?.id !== started
  if (started !== null && job?.id === started) setStarted(null)

  // 진행 중이던 작업이 끝나면 프로젝트 목록을 다시 받는다.
  const [lastCurrent, setLastCurrent] = useState<string | null>(null)
  if ((current?.id ?? null) !== lastCurrent) {
    if (lastCurrent && !current) projects.refresh()
    setLastCurrent(current?.id ?? null)
  }
  const output = useJobOutput(showJob && !pending ? job : null, active, jobsData.refresh)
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

  // 출력 대화상자(파일 검사, 컨테이너 목록, 로그)와 새 프로젝트 대화상자.
  const [outputReq, setOutputReq] = useState<OutputRequest | null>(null)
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

  const navItem = (kind: 'projects' | 'global-env', icon: IconName, label: string, extra?: ReactNode) => (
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
      {SOON.map((s) => (
        <button key={s.id} type="button" className="sidebar-nav-item cmgr-soon" aria-disabled="true" tabIndex={-1}>
          <IconImage name={s.icon} size={16} />
          <span>{t(s.key)}</span>
          <span className="cmgr-soon-tag">{t('containerManager.nav.soon')}</span>
        </button>
      ))}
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
    page = (
      <SidebarLayout
        className="cmgr-window"
        narrowWidth={NARROW_WIDTH}
        navLabel={t('containerManager.nav.label')}
        nav={sidebarNav}
        header={
          <>
            <h2 className="sidebar-title">
              {projectsPage ? t('containerManager.nav.projects') : t('containerManager.nav.globalEnv')}
            </h2>
            {projectsPage && data?.configured && (
              <span className="cmgr-sub">{t('containerManager.projects.summary', { count: list.length })}</span>
            )}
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
          job={pending ? null : job}
          pending={pending}
          output={output.output}
          waiting={output.waiting}
          projects={list}
          onBack={() => setShowJob(false)}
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
    </div>
  )
}

function startErrorOf(err: unknown): StartError {
  return err instanceof ApiError && err.code === 'job_busy' ? 'busy' : 'failed'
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
