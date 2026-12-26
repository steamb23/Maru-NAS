// 결과에서 고른 항목의 파일 작업: 확인 대화상자, 하나씩 실행, 실패 안내, 결과 보정.
import type { ParseKeys } from 'i18next'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError, deleteFile, fetchTrashVolumes, renameFile, trashFile } from '../../api/client'
import type { DiskUsageRemovedRequest } from '../../api/types.gen'
import { FailuresBody } from '../../files/DeleteBody'
import { byParent } from '../../files/entries'
import { askFolder } from '../../files/folderDialog'
import { groupFailures, notifyFilesChanged, runEach } from '../../files/ops'
import { TRASH, dirName, joinPath, volumeOf } from '../../files/paths'
import { withStepUp } from '../../files/stepUp'
import type { Dialogs } from '../../shell/dialogPresets'
import type { Size } from '../../windows/geometry'
import { DeleteItemsBody } from './OpDialogs'
import { type OpItem, blockedReason, moveByCopy } from './fileOps'

type Action = DiskUsageRemovedRequest['action']

export interface RunningOp {
  labelKey: ParseKeys
  done: number
  total: number
}

export interface DiskOps {
  running: RunningOp | null
  stop: () => void
  // trash는 휴지통으로 옮긴다(휴지통이 없는 디스크면 영구 삭제를 묻는다).
  trash: (items: readonly OpItem[]) => Promise<void>
  remove: (items: readonly OpItem[]) => Promise<void>
  move: (items: readonly OpItem[]) => Promise<void>
}

const LABELS: Record<Action, { running: ParseKeys; failed: ParseKeys }> = {
  trash: { running: 'files.ops.trashing', failed: 'files.ops.trashFailed' },
  delete: { running: 'files.ops.deleting', failed: 'files.ops.deleteFailed' },
  move: { running: 'files.ops.moving', failed: 'files.ops.moveFailed' },
}

const codeOf = (err: unknown) => (err instanceof ApiError ? err.code : undefined)

// onRemoved는 없어진 경로를 결과에서 빼는 함수다. 창을 닫은 뒤(다른 디스크로 옮기기)에도 불릴 수 있다.
export function useDiskOps(dialogs: Dialogs, bounds: () => Size, onRemoved: (paths: string[], action: Action) => void): DiskOps {
  const { t } = useTranslation()
  const [running, setRunning] = useState<RunningOp | null>(null)
  const ctl = useRef<AbortController | null>(null)
  useEffect(() => () => ctl.current?.abort(), [])

  // run은 항목을 하나씩 하고, keep이 고른 실패 항목을 돌려준다. 세션이 끝났거나 확인을 취소하면 거기서 멈춘다.
  const run = async (
    action: Action,
    items: readonly OpItem[],
    op: (it: OpItem) => Promise<unknown>,
    more: { target?: string; keep?: (err: unknown) => boolean; stopOn?: (err: unknown) => boolean } = {},
  ): Promise<OpItem[]> => {
    const c = new AbortController()
    ctl.current = c
    const labels = LABELS[action]
    setRunning({ labelKey: labels.running, done: 0, total: items.length })
    const done: OpItem[] = []
    const quiet = (err: unknown) => err instanceof ApiError && (err.status === 401 || err.code === 'security_required')
    const res = await runEach(
      items,
      async (it) => {
        try {
          await withStepUp(dialogs.scope, () => op(it))
          done.push(it)
        } catch (err) {
          if (quiet(err) || more.stopOn?.(err)) c.abort()
          throw err
        }
      },
      (p) => setRunning({ labelKey: labels.running, ...p }),
      c.signal,
    )
    setRunning(null)
    if (done.length > 0) {
      const gone = done.map((i) => i.path)
      notifyFilesChanged({ dirs: [...byParent(done).keys(), ...(action === 'trash' ? [TRASH] : []), ...(more.target ? [more.target] : [])], gone })
      onRemoved(gone, action)
    }
    const shown = res.failures.filter((f) => !more.keep?.(f.err) && !quiet(f.err))
    if (shown.length > 0) {
      await dialogs.alert({ title: t(labels.failed), message: <FailuresBody groups={groupFailures(shown, (i) => i.name)} /> })
    }
    return res.failures.filter((f) => more.keep?.(f.err)).map((f) => f.item)
  }

  // allowed는 묻기 전에 다룰 수 있는지 본다. 메뉴는 확인이 끝나기 전에 열릴 수 있다. 다룰 수 없으면 이유를 알린다.
  const allowed = async (items: readonly OpItem[], action: Action): Promise<boolean> => {
    const reason = await blockedReason(items, new AbortController().signal)
    if (reason) await dialogs.alert({ title: t(LABELS[action].failed), message: t(reason) })
    return reason === null
  }

  const remove = async (items: readonly OpItem[], mode: 'permanent' | 'noTrash' = 'permanent') => {
    const ok = await dialogs.confirm({
      title: items.length === 1 ? t('files.delete.titleOne', { name: items[0].name }) : t('files.delete.titleMany', { count: items.length, total: items.length }),
      message: <DeleteItemsBody items={items} mode={mode} />,
      confirmLabel: t('files.delete.confirm'),
      danger: true,
      size: { width: 400 },
    })
    if (ok) await run('delete', items, (it) => deleteFile(it.path, it.type === 'dir'))
  }

  const trash = async (items: readonly OpItem[]) => {
    if (!(await allowed(items, 'trash'))) return
    let none = false
    try {
      const { volumes } = await fetchTrashVolumes()
      none = items.every((i) => volumeOf(volumes, dirName(i.path))?.kind === 'none')
    } catch {
      // 모르면 휴지통에 넣어 본다.
    }
    if (none) return remove(items, 'noTrash')
    const choice = await dialogs.message({
      title:
        items.length === 1
          ? t('files.delete.trashTitleOne', { name: items[0].name })
          : t('files.delete.trashTitleMany', { count: items.length, total: items.length }),
      message: <DeleteItemsBody items={items} mode="trash" />,
      buttons: [
        { id: 'permanent', labelKey: 'files.delete.permanentButton' },
        { id: 'cancel', labelKey: 'dialog.cancel' },
        { id: 'trash', labelKey: 'files.delete.trashButton', tone: 'primary' },
      ],
      focusId: 'trash',
      size: { width: 400 },
    })
    if (choice === 'permanent') return remove(items)
    if (choice !== 'trash') return
    const left = await run('trash', items, (it) => trashFile(it.path), { keep: (err) => codeOf(err) === 'no_trash' })
    if (left.length > 0) await remove(left, 'noTrash')
  }

  const move = async (items: readonly OpItem[]) => {
    if (!(await allowed(items, 'move'))) return
    const to = await askFolder(dialogs.scope, {
      title: items.length === 1 ? t('diskUsage.move.titleOne', { name: items[0].name }) : t('diskUsage.move.titleMany', { count: items.length }),
      confirmLabel: t('diskUsage.move.button'),
      sources: items.map((i) => i.path),
    })
    if (!to) return
    const cross = (err: unknown) => codeOf(err) === 'cross_device'
    const same = (it: OpItem) => volumeOf(to.volumes, it.path)?.top === volumeOf(to.volumes, to.path)?.top
    const copies = to.volumes.length > 0 ? items.filter((i) => !same(i)) : []
    const renames = items.filter((i) => !copies.includes(i))
    // 같은 볼륨으로 보여도 안에 다른 마운트가 있으면 이름 바꾸기가 거절되므로 그 항목은 복사로 옮긴다.
    if (renames.length > 0) {
      copies.push(...(await run('move', renames, (it) => renameFile(it.path, joinPath(to.path, it.name)), { target: to.path, keep: cross })))
    }
    for (const [dir, list] of byParent(copies)) {
      moveByCopy({ dir, names: list.map((i) => i.name), target: to.path, roots: to.roots, scope: dialogs.scope, bounds: bounds() }, (paths) =>
        onRemoved(paths, 'trash'),
      )
    }
  }

  return { running, stop: () => ctl.current?.abort(), trash, remove: async (items) => void ((await allowed(items, 'delete')) && (await remove(items))), move }
}
