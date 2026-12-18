// 디스크 용량 분석 창: 왼쪽에 분석할 대상, 오른쪽에 시작 화면·진행·결과. 설계는 .claude/docs/disk-usage.md.
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError } from '../../api/client'
import { fetchDiskUsageScan, fetchDiskUsageTargets, stopDiskUsageScan } from '../../api/diskUsage'
import { useAuthStore } from '../../auth/store'
import { useOpenWithStore } from '../../files/openWithStore'
import type { DiskUsageDetached, DiskUsageRecord, DiskUsageScan, DiskUsageScanRequest, DiskUsageTarget, DiskUsageTargets } from '../../api/types.gen'
import { useLanguage } from '../../i18n'
import { IconImage } from '../../icons/IconImage'
import { SecurityGate } from '../../security/SecurityGate'
import { SidebarLayout } from '../../shell/SidebarLayout'
import type { ContextMenuItem } from '../../shell/contextMenu'
import { useContextMenuStore } from '../../shell/contextMenuStore'
import { useDialogs } from '../../shell/dialogPresets'
import type { WindowViewProps } from '../types'
import { formatBytes, percentOf } from '../common/format'
import { ResultPage, type ResultStart } from './ResultPage'
import { ScanPage } from './ScanPage'
import { StartPage } from './StartPage'
import { chooseMode, confirmDelete, manageRecords } from './diskDialogs'
import { DEFAULT_FOLDER_SORT, MODE_ICONS, MODE_KEYS, type Mode, TARGET_ICONS, blocksScan, endedKey, errorKey, scanFor, whenText } from './model'
import { Failed, Spinner } from './parts'
import { startScan } from './scans'
import { useTargetName } from './useTargetName'

const NARROW = 720
// 대상과 진행 상황을 다시 받는 주기. 스캔하는 동안은 짧게 본다. 창이 뒤에 있으면 주기 요청을 멈춘다.
const SCAN_POLL_MS = 1500
const IDLE_POLL_MS = 60_000

const idOf = (t: Pick<DiskUsageTarget, 'kind' | 'path'>) => `${t.kind}:${t.path}`

interface Selected {
  // id는 대상(idOf)이다.
  id: string
  // n은 같은 대상을 다른 곳에서 다시 열 때 화면을 새로 그리게 한다.
  n: number
  start: ResultStart
  // record는 고른 기록이다. null이면 가장 최근 기록이다.
  record: DiskUsageRecord | null
}

interface Ended {
  target: string
  name: string
  code: string | undefined
}

export function DiskUsageWindow({ active }: WindowViewProps) {
  const { t } = useTranslation()
  const lang = useLanguage()
  const dialogs = useDialogs()
  const nameOf = useTargetName()
  const rootRef = useRef<HTMLDivElement>(null)
  const [data, setData] = useState<DiskUsageTargets | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [round, setRound] = useState(0)
  const [selected, setSelected] = useState<Selected | null>(null)
  // peek은 스캔하는 동안 이전 결과를 보기로 한 스캔이다.
  const [peek, setPeek] = useState<string | null>(null)
  const [ended, setEnded] = useState<readonly Ended[]>([])
  // deleted는 기록을 지운 횟수다.
  const [deleted, setDeleted] = useState(0)
  // folderSort는 폴더 표의 순서다. 다른 대상이나 탭으로 가도 창을 닫을 때까지 유지한다.
  const [folderSort, setFolderSort] = useState(DEFAULT_FOLDER_SORT)
  const refresh = useCallback(() => setRound((n) => n + 1), [])
  // 사용자가 정한 연결(설정의 파일 형식). 결과의 파일을 미리보기 창에 열 때 쓴다(파일 탐색기와 같다).
  const username = useAuthStore((s) => s.user?.username ?? '')
  useEffect(() => {
    void useOpenWithStore.getState().load(username)
  }, [username])

  const scanning = (data?.scans.length ?? 0) > 0
  // 창이 앞으로 나올 때마다, 그리고 refresh할 때마다 바로 받고, 그 뒤로 주기적으로 받는다.
  useEffect(() => {
    if (!active) return
    const ctl = new AbortController()
    let timer = 0
    const load = async () => {
      try {
        const next = await fetchDiskUsageTargets(ctl.signal)
        if (ctl.signal.aborted) return
        setData(next)
        setError(null)
      } catch (err) {
        if (ctl.signal.aborted) return
        setError(err)
      }
      timer = window.setTimeout(() => void load(), scanning ? SCAN_POLL_MS : IDLE_POLL_MS)
    }
    void load()
    return () => {
      ctl.abort()
      window.clearTimeout(timer)
    }
  }, [active, round, scanning])

  // 보던 스캔이 목록에서 빠지면 끝난 것이다. 중단됐으면 이유를 보인다(끝난 스캔은 새 결과로 바로 바뀐다).
  const watched = useRef<ReadonlyMap<string, DiskUsageScan>>(new Map())
  useEffect(() => {
    if (!data) return
    // scanned는 스캔한 대상의 이름이다(시스템 디스크와 홈은 화면 문구).
    const scanned = (s: DiskUsageScan) => {
      const at = data.targets.find((x) => x.path === s.target)
      return at ? nameOf(at) : s.name
    }
    const now = new Map(data.scans.filter((s) => s.mine).map((s) => [s.id, s]))
    for (const [id, scan] of watched.current) {
      if (now.has(id)) continue
      fetchDiskUsageScan(id).then(
        (s) => {
          if (s.state === 'interrupted') setEnded((all) => [...all.filter((e) => e.target !== s.target), { target: s.target, name: scanned(scan), code: s.code }])
          // 목록을 받는 사이에 시작한 스캔이다. 다음 목록에서 다시 본다.
          else if (s.state === 'running') watched.current = new Map(watched.current).set(id, s)
        },
        () => {},
      )
    }
    watched.current = now
  }, [data, nameOf])

  const scanOf = (x: DiskUsageTarget) => scanFor(data?.scans.filter((s) => !s.result) ?? [], x.path)
  const target = data?.targets.find((x) => idOf(x) === selected?.id) ?? null
  const select = (x: DiskUsageTarget | null, start: ResultStart = {}) => {
    setSelected((s) => (x ? { id: idOf(x), n: (s?.n ?? 0) + 1, start, record: null } : null))
    setPeek(null)
  }

  const begin = async (req: DiskUsageScanRequest): Promise<boolean> => {
    try {
      const scan = await startScan(dialogs.scope, req)
      if (!scan) return false
      setEnded((all) => all.filter((e) => e.target !== scan.target))
      // 목록에 나오기 전에 끝나도 결과를 알 수 있게 여기서부터 지켜본다.
      watched.current = new Map(watched.current).set(scan.id, scan)
      refresh()
      return true
    } catch (err) {
      if (req.dir && err instanceof ApiError && err.code === 'not_found') {
        const name = req.dir.slice(req.dir.lastIndexOf('/') + 1)
        const drop = await dialogs.confirm({ title: t('diskUsage.gone.title', { name }), message: t('diskUsage.gone.body'), confirmLabel: t('diskUsage.gone.confirm') })
        return drop ? begin({ ...req, gone: true }) : false
      }
      // 다른 탭이나 다른 사용자가 시작한 스캔 때문에 거절됐으면 그 스캔이 바로 보이게 한다.
      refresh()
      await dialogs.alert({ title: t('diskUsage.scan.failed'), message: t(errorKey(err)) })
      return false
    }
  }
  const scanTarget = async (x: DiskUsageTarget, initial: Mode = 'full') => {
    const mode = await chooseMode(dialogs.scope, t, x, nameOf(x), initial)
    if (mode && (await begin({ target: x.path, mode }))) select(x)
  }
  const stop = async (s: DiskUsageScan) => {
    try {
      await stopDiskUsageScan(s.id)
    } catch (err) {
      // 그 사이에 끝났으면(404) 새로 받으면 된다.
      if (!(err instanceof ApiError && err.status === 404)) await dialogs.alert({ title: t('diskUsage.scan.stopFailed'), message: t(errorKey(err)) })
    }
    refresh()
  }
  const manage = async (record: Pick<DiskUsageRecord, 'target'>, name: string, baseId?: string) => {
    const picked = await manageRecords(dialogs, t, {
      target: record.target,
      name,
      baseId,
      onChanged: () => {
        setDeleted((n) => n + 1)
        refresh()
      },
    })
    if (picked) setSelected((s) => s && { ...s, record: picked })
  }
  const deleteDetached = async (d: DiskUsageDetached) => {
    const done = await confirmDelete(
      dialogs,
      t,
      d.ids,
      t('diskUsage.records.deleteTitle', { count: d.ids.length }),
      <p>{t('diskUsage.records.detachedBody', { name: d.latest.kind === 'system' ? t('diskUsage.target.system') : d.name })}</p>,
      t('diskUsage.records.delete'),
    )
    if (done) refresh()
  }

  if (error instanceof ApiError && error.code === 'security_required') {
    return (
      <div className="du-gate">
        <SecurityGate messageKey="diskUsage.security.files" target="files" level={error.required} onVerified={refresh} />
      </div>
    )
  }
  if (!data) {
    return <div className="du-gate">{error ? <Failed error={error} onRetry={refresh} /> : <Spinner label={t('diskUsage.loading')} />}</div>
  }

  const scan = target ? scanOf(target) : undefined
  const latest = target?.latest
  const showScan = scan !== undefined && (peek !== scan.id || !latest)
  const wholeTarget = latest && target && latest.target !== target.path ? data.targets.find((x) => x.path === latest.target) : target
  const groups: { label: string; items: DiskUsageTarget[] }[] = [
    { label: t('diskUsage.nav.disks'), items: data.targets.filter((x) => x.kind === 'disk' || x.kind === 'system') },
    { label: t('diskUsage.nav.shares'), items: data.targets.filter((x) => x.kind === 'share') },
    { label: t('diskUsage.nav.personal'), items: data.targets.filter((x) => x.kind === 'home') },
  ]
  const nav = groups
    .filter((g) => g.items.length > 0)
    .map((g) => (
      <div key={g.label} role="group" aria-label={g.label} className="du-nav-group">
        <div className="du-nav-label">{g.label}</div>
        {g.items.map((x) => {
          const disk = data.targets.find((d) => d.path === x.disk)
          return (
            <button key={idOf(x)} type="button" className="du-target" aria-current={x === target ? 'page' : undefined} onClick={() => select(x)}>
              <IconImage name={TARGET_ICONS[x.kind]} size={16} />
              <span className="du-ell">{nameOf(x)}</span>
              {scanOf(x) && <Spinner label={t('diskUsage.item.scanning')} />}
              {x.total ? (
                <span className="meter" aria-hidden="true">
                  <span className="meter-fill" style={{ width: `${percentOf(x.used ?? 0, x.total)}%` }} />
                </span>
              ) : null}
              <span className="du-target-sub du-num du-ell">
                {x.total ? `${formatBytes(x.used ?? 0, lang)} / ${formatBytes(x.total, lang)}` : x.kind === 'home' ? x.name : disk ? nameOf(disk) : ''}
              </span>
            </button>
          )
        })}
      </div>
    ))

  // shown은 지금 보이는 기록이다.
  const shown = showScan || !latest ? null : (selected?.record ?? latest)
  const moreItems = (): ContextMenuItem[] => [
    { kind: 'action', id: 'start', labelKey: 'diskUsage.start.back', icon: 'view-grid-symbolic', onSelect: () => select(null) },
    ...(latest
      ? [{ kind: 'action', id: 'records', labelKey: 'diskUsage.records.menu', icon: 'view-list-symbolic', onSelect: () => void manage(latest, wholeTarget ? nameOf(wholeTarget) : latest.name) } satisfies ContextMenuItem]
      : []),
  ]
  // 공유 폴더를 디스크의 결과로 보고 있으면 그 결과에서 이 폴더만 다시 스캔한다.
  const rescan = () => {
    if (!target) return
    if (latest && latest.target !== target.path && latest.state === 'done') void begin({ result: latest.id, dir: target.path })
    else void scanTarget(target, latest?.mode ?? 'full')
  }
  const busy = shown ? scanFor(data.scans, shown.target) : undefined
  const head = showScan ? scan : shown
  const header = target ? (
    <div className="du-head">
      <h2 className="du-ell">{nameOf(target)}</h2>
      {head && (
        <span className={head.mode === 'full' ? 'badge du-accent' : 'badge'}>
          <IconImage name={MODE_ICONS[head.mode]} size={12} />
          {t(MODE_KEYS[head.mode])}
        </span>
      )}
      {shown && shown.state !== 'done' && <span className="badge du-warn">{t('diskUsage.records.partialBadge')}</span>}
      {shown && <span className="du-sub du-num du-ell du-head-when">{t('diskUsage.target.scanned', { when: whenText(shown.at, lang) })}</span>}
      <span className="du-spacer" />
      {shown && (
        <button type="button" className="du-tool" disabled={busy !== undefined && blocksScan(busy)} title={t('diskUsage.scan.again')} onClick={rescan}>
          <IconImage name="view-refresh-symbolic" size={16} />
          <span className="du-tool-label">{t('diskUsage.scan.again')}</span>
        </button>
      )}
      <button
        type="button"
        className="du-tool icon"
        aria-label={t('diskUsage.more')}
        title={t('diskUsage.more')}
        aria-haspopup="menu"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect()
          useContextMenuStore.getState().openAt({ x: r.right, y: r.bottom + 4 }, moreItems(), e.detail === 0)
        }}
      >
        <IconImage name="view-more-symbolic" size={16} />
      </button>
    </div>
  ) : undefined

  return (
    <div className="du-root" ref={rootRef}>
      <SidebarLayout className="du-window" narrowWidth={NARROW} navLabel={t('diskUsage.nav.label')} navItems=".du-target" nav={nav} title={t('diskUsage.start.title')} header={header}>
        {ended.map((e) => (
          <p key={e.target} className="addon-banner warning du-banner" role="alert">
            <span>
              {t('diskUsage.ended.title', { name: e.name })} {t(endedKey(e.code))}
            </span>
            <button type="button" className="addon-button" onClick={() => setEnded((all) => all.filter((x) => x.target !== e.target))}>
              {t('dialog.close')}
            </button>
          </p>
        ))}
        {error !== null && (
          <p className="addon-banner warning du-banner" role="alert">
            {t('addonWindow.disconnected')}
          </p>
        )}
        {!target ? (
          <StartPage data={data} scanOf={scanOf} onOpen={select} onScan={(x) => void scanTarget(x)} onDeleteDetached={(d) => void deleteDetached(d)} />
        ) : showScan && scan ? (
          <ScanPage scan={scan} name={nameOf(target)} top={target.path} onStop={() => void stop(scan)} onPrevious={latest ? () => setPeek(scan.id) : undefined} onScan={blocksScan(scan) ? undefined : () => void scanTarget(target)} />
        ) : latest && selected ? (
          <ResultPage
            key={`${selected.id}|${selected.n}`}
            target={target}
            name={nameOf(target)}
            wholeName={wholeTarget ? nameOf(wholeTarget) : latest.name}
            latest={latest}
            chosen={selected.record}
            onRecord={(r) => setSelected((s) => s && { ...s, record: r })}
            version={deleted}
            start={selected.start}
            admin={data.admin}
            scan={busy}
            dialogs={dialogs}
            rootRef={rootRef}
            onRescanFolder={(r, dir) => void begin({ result: r.id, dir })}
            onScan={(full) => void scanTarget(target, full ? 'full' : 'own')}
            onStop={(s) => void stop(s)}
            onManage={(r, baseId) => void manage(r, wholeTarget ? nameOf(wholeTarget) : r.name, baseId)}
            onWhole={(start) => wholeTarget && select(wholeTarget, start)}
            onChanged={refresh}
            folderSort={folderSort}
            onFolderSort={setFolderSort}
          />
        ) : (
          <div className="du-center">
            <IconImage name={TARGET_ICONS[target.kind]} size={40} />
            <p>{t('diskUsage.start.neverOf', { name: nameOf(target) })}</p>
            <button type="button" className="addon-button primary" onClick={() => void scanTarget(target)}>
              {t('diskUsage.scan.start')}
            </button>
          </div>
        )}
      </SidebarLayout>
    </div>
  )
}
