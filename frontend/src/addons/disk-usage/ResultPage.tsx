// 스캔 결과 화면: 탭(폴더, 큰 파일, 파일 종류, 오래된 파일, 소유자, 증가량)과 시각화 전환, 안내, 기록 고르기.
import type { ParseKeys } from 'i18next'
import { type KeyboardEvent, type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { fetchDiskUsageRecords, reportDiskUsageRemoved } from '../../api/diskUsage'
import type { DiskUsageRecord, DiskUsageScan, DiskUsageTarget } from '../../api/types.gen'
import { openFilesAt } from '../../files/filesNav'
import type { PreviewKind } from '../../files/kinds'
import { openMenuItems, resolveKind } from '../../files/openWith'
import { chooseOpenWith } from '../../files/openWithDialog'
import { useOpenWithStore } from '../../files/openWithStore'
import { dirName, within } from '../../files/paths'
import { useLanguage } from '../../i18n'
import type { Dialogs } from '../../shell/dialogPresets'
import { openViewer } from '../../viewer/viewerStore'
import type { Size } from '../../windows/geometry'
import { formatBytes, formatCount, formatPercent } from '../common/format'
import { AgesView } from './AgesView'
import { FilesView } from './FilesView'
import { FoldersView } from './FoldersView'
import { GrowthView } from './GrowthView'
import { KindsView } from './KindsView'
import { OwnersView } from './OwnersView'
import { ScanProgress } from './ScanPage'
import { CHARTS, type Chart, useChartStore } from './chartStore'
import { type FolderSort, TABS, TAB_KEYS, type Tab, baseFor, blocksScan, isLatest, resultKeyOf, scanPercent, scopeOf } from './model'
import { Select } from './parts'
import { type OpItem, previewItemOf } from './fileOps'
import type { FilesPreset, ViewProps } from './result'
import { canOpen } from './useBlocked'
import { useDiskOps } from './useDiskOps'
import { useResource } from './useResource'

const CHART_KEYS: Record<Chart, ParseKeys> = {
  off: 'diskUsage.chart.off',
  treemap: 'diskUsage.chart.treemap',
  ring: 'diskUsage.chart.ring',
}

// ResultStart는 이 화면을 열 때 보일 곳이다(다른 대상의 결과에서 넘어올 때).
export interface ResultStart {
  dir?: string
  files?: FilesPreset
}

interface Props {
  target: DiskUsageTarget
  name: string
  // wholeName은 기록 전체(디스크)의 이름이다.
  wholeName: string
  latest: DiskUsageRecord
  // chosen은 고른 기록이다. null이면 가장 최근 기록이다.
  chosen: DiskUsageRecord | null
  onRecord: (record: DiskUsageRecord | null) => void
  // version은 기록을 지울 때마다 바뀐다(기록 목록을 다시 받는다).
  version: number
  start: ResultStart
  admin: boolean
  // scan은 이 기록의 대상에서 진행 중인 스캔이다.
  scan: DiskUsageScan | undefined
  dialogs: Dialogs
  rootRef: RefObject<HTMLElement | null>
  onRescanFolder: (record: DiskUsageRecord, dir: string) => void
  onScan: (full: boolean) => void
  onStop: (scan: DiskUsageScan) => void
  onManage: (record: DiskUsageRecord, baseId?: string) => void
  // onWhole은 기록 전체의 대상으로 옮겨 간다(보고 있는 공유 폴더 밖의 폴더를 열 때).
  onWhole: (start: ResultStart) => void
  onChanged: () => void
  folderSort: FolderSort
  onFolderSort: (sort: FolderSort) => void
}

export function ResultPage({ target, name, wholeName, latest, chosen, onRecord, version, start, admin, scan, dialogs, rootRef, onRescanFolder, onScan, onStop, onManage, onWhole, onChanged, folderSort, onFolderSort }: Props) {
  const { t } = useTranslation()
  const lang = useLanguage()
  const [tab, setTab] = useState<Tab>(start.files ? 'files' : 'folders')
  const [preset, setPreset] = useState<{ n: number; value: FilesPreset }>({ n: 0, value: start.files ?? {} })
  // 고른 기록이 바뀌면 다시 받는다(그 사이 중지한 스캔의 기록은 전에 받은 목록에 없다).
  const listed = useResource(`${latest.target}|${resultKeyOf(latest)}|${chosen?.id ?? ''}|${version}`, (signal) => fetchDiskUsageRecords(latest.target, signal))
  // changed는 이 화면에서 지우거나 옮긴 뒤의 요약이다. 목록을 다시 받기 전까지 쓴다.
  const [changed, setChanged] = useState<DiskUsageRecord | null>(null)
  const records = useMemo(() => {
    const list = listed.data ?? [latest]
    return changed ? list.map((r) => (r.id === changed.id && (changed.changed ?? 0) > (r.changed ?? 0) ? changed : r)) : list
  }, [listed.data, latest, changed])
  const kept = chosen && records.find((r) => r.id === chosen.id && !r.hidden)
  const record = kept ?? chosen ?? records.find((r) => r.id === latest.id) ?? latest
  // 고른 기록을 지웠으면 가장 최근 기록으로 돌아간다.
  const lost = chosen !== null && !kept && listed.data !== null && !listed.stale
  useEffect(() => {
    if (lost) onRecord(null)
  }, [lost, onRecord])
  const top = scopeOf(target, record)
  const whole = top === record.target
  const [dir, setDir] = useState(start.dir ?? top)
  const [wanted, setWanted] = useState<{ id: string; at: number } | undefined>()
  const base = baseFor(records, record, wanted)
  const chart = useChartStore((s) => s.chart)
  const openRules = useOpenWithStore((s) => s.rules)
  const openWithReady = useOpenWithStore((s) => s.status === 'ready')
  useEffect(() => {
    void useChartStore.getState().load()
  }, [])

  const bounds = useCallback((): Size => {
    const area = rootRef.current?.closest('.desktop-area')
    return { width: area?.clientWidth ?? window.innerWidth, height: area?.clientHeight ?? window.innerHeight }
  }, [rootRef])
  const recordRef = useRef(record.id)
  useEffect(() => {
    recordRef.current = record.id
  })
  const ops = useDiskOps(dialogs, bounds, (paths, action) => {
    reportDiskUsageRemoved(recordRef.current, paths, action).then(
      (r) => {
        setChanged(r)
        onChanged()
      },
      // 결과를 고치지 못해도 파일 작업은 끝났다. 다시 스캔하면 맞는다.
      () => {},
    )
  })

  const go = (next: ResultStart) => {
    const at = next.files ? next.files.dir : next.dir
    if (at !== undefined && !within(at, top)) return onWhole(next)
    if (next.files) {
      const value = next.files
      setPreset((p) => ({ n: p.n + 1, value }))
      setTab('files')
    } else if (next.dir !== undefined) {
      setDir(next.dir)
      setTab('folders')
    }
  }
  const current = isLatest(records, record)
  const fixedBlock: ParseKeys | null =
    record.kind === 'system' ? 'diskUsage.blocked.system' : record.state !== 'done' ? 'diskUsage.blocked.partial' : !current ? 'diskUsage.blocked.old' : null
  const onOpenFiles: ViewProps['onOpenFiles'] = (item) =>
    openFilesAt(item.type === 'dir' ? { path: item.path } : { path: dirName(item.path), select: item.name }, bounds())
  // 미리보기는 파일 탐색기와 같은 연결(resolveKind)과 메뉴(openMenuItems)를 쓰고, 파일 탐색기의 API로 읽는다.
  const preview = (item: OpItem, kind: PreviewKind) => openViewer({ path: item.path, name: item.name, kind }, bounds())
  const onPreview: ViewProps['onPreview'] = (item) => {
    const kind = canOpen(fixedBlock) ? resolveKind(previewItemOf(item), openRules) : null
    if (kind) preview(item, kind)
  }
  const openItems: ViewProps['openItems'] = (item, reason) =>
    openMenuItems(previewItemOf(item), openRules, (kind) => preview(item, kind), {
      onChoose: openWithReady ? () => void chooseOpenWith(dialogs.scope, item.name) : undefined,
      // 이유는 아래 막대에 보이므로 메뉴에는 옆 항목(이동, 휴지통)과 같은 짧은 문구를 붙인다.
      blocked: canOpen(reason) ? undefined : 'diskUsage.blocked.short',
    })

  const idle = (
    <>
      <span className="du-num du-mut du-ell">
        {t('diskUsage.summary.counts', {
          size: formatBytes(record.size, lang),
          files: formatCount(record.files, lang),
          dirs: formatCount(record.dirs, lang),
        })}
      </span>
      {record.trashed ? <span className="du-mut du-ell">{t('diskUsage.summary.trashed', { size: formatBytes(record.trashed, lang) })}</span> : null}
    </>
  )
  const percent = scan ? scanPercent(scan) : null

  const view: ViewProps = {
    record,
    resultKey: resultKeyOf(record),
    base,
    top,
    topName: whole ? wholeName : name,
    wholeName,
    dir: within(dir, top) ? dir : top,
    onDir: setDir,
    admin,
    ops,
    fixedBlock,
    canRescan: current && !(scan && blocksScan(scan)),
    rescanning: scan?.result === record.id ? (scan.dir ?? null) : null,
    rescan: (d) => onRescanFolder(record, d),
    onShowFiles: (files) => go({ files }),
    onOpenFiles,
    onPreview,
    openItems,
    idle,
  }

  const tabs = TABS.filter((x) => x !== 'owners' || admin)
  const onTabKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    if (!step) return
    e.preventDefault()
    const next = tabs[(tabs.indexOf(tab) + step + tabs.length) % tabs.length]
    setTab(next)
    e.currentTarget.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus()
  }

  // missing은 집계되지 않은 크기다(디스크의 사용량과 견준다). 전체 사용량의 1%보다 작으면 알리지 않는다.
  const missing = record.used && record.used - record.size > record.used / 100 ? record.used - record.size : 0
  const banner = (() => {
    if (record.state !== 'done') {
      return { text: t(record.state === 'stopped' ? 'diskUsage.banner.stopped' : 'diskUsage.banner.interrupted'), button: t('diskUsage.scan.again'), run: () => onScan(record.mode === 'full') }
    }
    if (!current) return { text: t('diskUsage.banner.old'), button: t('diskUsage.banner.showLatest'), run: () => onRecord(null) }
    // 공유 폴더만 볼 때는 디스크의 다른 곳에서 읽지 못한 폴더를 알리지 않는다.
    if (record.unreadable > 0 && whole) {
      const values = { count: record.unreadable, total: formatCount(record.unreadable, lang), size: formatBytes(missing, lang) }
      const text = t(missing ? 'diskUsage.banner.unreadableSize' : 'diskUsage.banner.unreadable', values)
      return record.mode === 'own' && target.full ? { text, button: t('diskUsage.banner.full'), run: () => onScan(true) } : { text }
    }
    return null
  })()
  const onlyWhole = !whole && tab !== 'folders' && tab !== 'files'

  return (
    <div className="du-result">
      {banner && (
        <p className="addon-banner notice du-banner">
          <span>{banner.text}</span>
          {banner.button && !(scan && blocksScan(scan)) && (
            <button type="button" className="addon-button" onClick={banner.run}>
              {banner.button}
            </button>
          )}
        </p>
      )}
      {scan && (
        <div className="du-during" role="status">
          <span className="du-spin" aria-hidden="true" />
          <span className="du-ell">
            {t(scan.dir ? 'diskUsage.scan.folder' : 'diskUsage.scan.target', { name: scan.dir ? scan.dir.slice(scan.dir.lastIndexOf('/') + 1) : wholeName })}
          </span>
          <ScanProgress scan={scan} />
          <span className="du-mut du-num">{percent === null ? formatBytes(scan.size, lang) : formatPercent(percent, lang, 0)}</span>
          <span className="du-spacer" />
          <button type="button" className="du-tool" onClick={() => onStop(scan)}>
            {t('diskUsage.scan.stop')}
          </button>
        </div>
      )}
      <div className="du-tabs-row">
        <div className="du-tabs" role="tablist" aria-label={t('diskUsage.tabs.label')} onKeyDown={onTabKey}>
          {tabs.map((x) => (
            <button key={x} type="button" role="tab" data-tab={x} className="du-tab" aria-selected={x === tab} tabIndex={x === tab ? 0 : -1} onClick={() => setTab(x)}>
              {t(TAB_KEYS[x])}
            </button>
          ))}
        </div>
        <div className="du-tab-select">
          <Select label={t('diskUsage.tabs.label')} value={tab} onChange={(v) => setTab(v as Tab)}>
            {tabs.map((x) => (
              <option key={x} value={x}>
                {t(TAB_KEYS[x])}
              </option>
            ))}
          </Select>
        </div>
        {tab === 'folders' && chart && (
          <div className="du-seg" role="group" aria-label={t('diskUsage.chart.label')}>
            {CHARTS.map((c) => (
              <button key={c} type="button" aria-pressed={c === chart} onClick={() => useChartStore.getState().set(c)}>
                {t(CHART_KEYS[c])}
              </button>
            ))}
          </div>
        )}
      </div>
      {onlyWhole && (
        <div className="du-whole du-sub" role="note">
          {t('diskUsage.banner.whole', { name: wholeName })}
        </div>
      )}
      <div className="du-view" role="tabpanel" aria-label={t(TAB_KEYS[tab])}>
        {tab === 'folders' && <FoldersView {...view} sort={folderSort} onSort={onFolderSort} />}
        {tab === 'files' && <FilesView key={preset.n} {...view} preset={preset.value} />}
        {tab === 'kinds' && <KindsView {...view} />}
        {tab === 'ages' && <AgesView {...view} />}
        {tab === 'owners' && <OwnersView {...view} />}
        {tab === 'growth' && (
          <GrowthView
            {...view}
            records={records}
            listing={!listed.data && !listed.error}
            onRecord={(id) => onRecord(records.find((r) => r.id === id) ?? null)}
            onBase={(r) => setWanted({ id: r.id, at: r.at })}
            onManage={() => onManage(record, base?.id)}
            onDir={(d) => go({ dir: d })}
          />
        )}
      </div>
    </div>
  )
}
