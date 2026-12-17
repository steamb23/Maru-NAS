// 옮길 폴더 고르기 대화상자의 내용. 파일 탐색기에 보이는 폴더(홈, 공유 폴더, 디스크)를 트리로 펼쳐 고른다. 쓸 수 없는 폴더와
// 옮기는 항목 자신(그 안 포함)은 고를 수 없다. 다른 디스크면 복사한 뒤 원본을 휴지통으로 옮긴다고 알린다(옮기는 일은 부른
// 쪽이 한다). 여는 함수는 folderDialog.tsx.
import { type KeyboardEvent, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { fetchFilesRoots, fetchListingRange, fetchTrashVolumes, makeFolder, openListing } from '../api/client'
import type { TrashVolume } from '../api/types.gen'
import { errorKey } from './messages'
import { askName } from './nameDialog'
import { type Root, dirName, joinPath, moveAllowed, rootsOf, volumeOf } from './paths'
import { withStepUp } from './stepUp'
import { IconImage } from '../icons/IconImage'
import type { DialogScope } from '../shell/dialogs'

// FolderChoice는 고른 폴더와, 옮기는 쪽이 디스크를 가르는 데 쓰는 사이드바 폴더·볼륨 목록이다.
export interface FolderChoice {
  path: string
  roots: readonly Root[]
  volumes: readonly TrashVolume[]
}

// PAGE는 폴더 하나에서 한 번에 받는 이름 수, MAX_DIRS는 보이는 하위 폴더 수다.
const PAGE = 500
const MAX_DIRS = 2000

interface Loaded {
  dirs: readonly string[]
  writable: boolean
  readOnly: boolean
}

async function loadDirs(path: string, refresh: boolean): Promise<Loaded> {
  const l = await openListing(path, refresh)
  const dirs: string[] = []
  for (let offset = 0; offset < l.total && dirs.length < MAX_DIRS; offset += PAGE) {
    const page = await fetchListingRange(l.id, { offset, limit: PAGE, sort: 'name', desc: false, query: '', namesOnly: true })
    const found = page.items.filter((i) => i.type === 'dir' && !i.badName).map((i) => i.name)
    dirs.push(...found)
    // 이름순은 폴더가 먼저다. 폴더가 아닌 항목이 나오면 더 없다.
    if (page.items.length === 0 || found.length < page.items.length) break
  }
  return { dirs, writable: l.writable, readOnly: l.shareReadOnly === true }
}

interface Row {
  path: string
  name: string
  depth: number
  root?: Root
}

interface Props {
  scope: DialogScope
  // sources는 옮길 항목의 경로다.
  sources: readonly string[]
  confirmLabel: string
  onDone: (c: FolderChoice) => void
  onCancel: () => void
}

export function FolderPicker({ scope, sources, confirmLabel, onDone, onCancel }: Props) {
  const { t } = useTranslation()
  const [roots, setRoots] = useState<readonly Root[] | null>(null)
  const [volumes, setVolumes] = useState<readonly TrashVolume[]>([])
  const [loaded, setLoaded] = useState<Readonly<Record<string, Loaded>>>({})
  const [errors, setErrors] = useState<Readonly<Record<string, unknown>>>({})
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const [selected, setSelected] = useState<string | null>(null)
  const [failed, setFailed] = useState<unknown>(null)
  const asked = useRef(new Set<string>())
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const ctl = new AbortController()
    fetchFilesRoots(ctl.signal).then(
      (r) => setRoots(rootsOf(r).filter((x) => x.reachable && !x.readOnly)),
      (err: unknown) => {
        if (!ctl.signal.aborted) setFailed(err)
      },
    )
    fetchTrashVolumes(ctl.signal).then(
      (v) => setVolumes(v.volumes),
      () => {},
    )
    return () => ctl.abort()
  }, [])

  const load = (path: string, refresh = false) => {
    if (asked.current.has(path) && !refresh) return
    asked.current.add(path)
    loadDirs(path, refresh).then(
      (l) => {
        setLoaded((s) => ({ ...s, [path]: l }))
        setErrors((s) => ({ ...s, [path]: undefined }))
      },
      (err: unknown) => {
        asked.current.delete(path)
        setErrors((s) => ({ ...s, [path]: err }))
      },
    )
  }
  const toggle = (path: string, to?: boolean) => {
    const on = to ?? !open.has(path)
    if (on) load(path)
    setOpen((s) => {
      const next = new Set(s)
      if (on) next.add(path)
      else next.delete(path)
      return next
    })
  }
  const select = (path: string) => {
    setSelected(path)
    load(path)
  }

  const rows: Row[] = []
  const walk = (path: string, name: string, depth: number, root?: Root) => {
    rows.push({ path, name, depth, root })
    if (open.has(path)) for (const d of loaded[path]?.dirs ?? []) walk(joinPath(path, d), d, depth + 1)
  }
  for (const r of roots ?? []) walk(r.path, r.kind === 'home' ? t('files.nav.home') : r.name, 0, r)

  const info = selected ? loaded[selected] : undefined
  const allowed = selected !== null && moveAllowed(sources, selected)
  const cross = selected !== null && volumes.length > 0 && sources.some((p) => volumeOf(volumes, p)?.top !== volumeOf(volumes, selected)?.top)
  let note: string | null = null
  if (selected) {
    if (errors[selected]) note = t(errorKey(errors[selected]))
    else if (!allowed) note = t(sources.every((p) => dirName(p) === selected) ? 'files.folderPicker.sameFolder' : 'files.folderPicker.inside')
    else if (info && !info.writable) note = t(info.readOnly ? 'files.ops.errors.share_read_only' : 'files.toolbar.uploadDenied')
    else if (cross) note = t('files.folderPicker.cross')
  }
  const ok = allowed && info?.writable === true

  const newFolder = async () => {
    if (!selected) return
    const made = await askName(scope, {
      mode: 'mkdir',
      initial: t('files.name.newFolder'),
      folder: true,
      submit: (name) => withStepUp(scope, () => makeFolder(joinPath(selected, name))),
    })
    if (!made) return
    load(selected, true)
    toggle(selected, true)
    select(joinPath(selected, made.name))
  }

  const onKeyDown = (e: KeyboardEvent, row: Row, i: number) => {
    const focusAt = (n: number) => listRef.current?.querySelectorAll<HTMLElement>('[role="treeitem"]')[n]?.focus()
    if (e.key === 'ArrowDown') focusAt(i + 1)
    else if (e.key === 'ArrowUp' && i > 0) focusAt(i - 1)
    else if (e.key === 'ArrowRight') toggle(row.path, true)
    else if (e.key === 'ArrowLeft') toggle(row.path, false)
    else if (e.key === 'Enter' || e.key === ' ') select(row.path)
    else return
    e.preventDefault()
  }

  return (
    <>
      <div className="files-folder-dialog">
        <div ref={listRef} className="files-folder-tree" role="tree" aria-label={t('files.folderPicker.label')} aria-busy={!roots && !failed}>
          {failed !== null && <p role="alert">{t(errorKey(failed))}</p>}
          {rows.map((r, i) => {
            const hasNo = loaded[r.path]?.dirs.length === 0
            return (
              <div
                key={`${r.root?.kind ?? ''}:${r.path}`}
                role="treeitem"
                tabIndex={selected === r.path || (!selected && i === 0) ? 0 : -1}
                aria-level={r.depth + 1}
                aria-selected={selected === r.path}
                aria-expanded={hasNo ? undefined : open.has(r.path)}
                className={selected === r.path ? 'files-folder-row sel' : 'files-folder-row'}
                style={{ paddingLeft: 6 + r.depth * 18 }}
                onClick={() => select(r.path)}
                onDoubleClick={() => toggle(r.path)}
                onKeyDown={(e) => onKeyDown(e, r, i)}
              >
                <button
                  type="button"
                  tabIndex={-1}
                  className="files-folder-toggle"
                  style={hasNo ? { visibility: 'hidden' } : undefined}
                  aria-label={t(open.has(r.path) ? 'files.folderPicker.collapse' : 'files.folderPicker.expand')}
                  onClick={(e) => {
                    e.stopPropagation()
                    toggle(r.path)
                  }}
                >
                  <span className={open.has(r.path) ? 'files-folder-arrow open' : 'files-folder-arrow'} aria-hidden="true" />
                </button>
                <IconImage
                  name={r.root ? (r.root.kind === 'home' ? 'user-home-symbolic' : r.root.kind === 'disk' ? 'drive-harddisk-symbolic' : 'folder-remote-symbolic') : 'folder-open-symbolic'}
                  size={16}
                />
                <span className="files-folder-name">{r.name}</span>
              </div>
            )
          })}
        </div>
        <p className="files-folder-note" role="status">
          {note}
        </p>
      </div>
      <div className="modal-buttons">
        <button type="button" className="addon-button files-folder-new" disabled={!info?.writable} onClick={() => void newFolder()}>
          {t('files.folderPicker.newFolder')}
        </button>
        <button type="button" className="addon-button" onClick={onCancel}>
          {t('dialog.cancel')}
        </button>
        <button
          type="button"
          className="addon-button primary"
          disabled={!ok}
          onClick={() => selected && onDone({ path: selected, roots: roots ?? [], volumes })}
        >
          {confirmLabel}
        </button>
      </div>
    </>
  )
}
