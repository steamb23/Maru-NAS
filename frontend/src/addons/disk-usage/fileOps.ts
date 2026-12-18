// 결과에서 고른 항목의 파일 작업(휴지통, 영구 삭제, 이동)의 계산과 다른 디스크로 옮기기. 작업은 파일 탐색기의 API를
// 그대로 쓰므로 권한, 보이는 폴더, 공유 폴더 권한, 보안 확인이 똑같이 적용된다(root를 쓰지 않는다).
import type { ParseKeys } from 'i18next'
import { ApiError, fetchFileInfo, trashFile } from '../../api/client'
import type { DiskUsageItem } from '../../api/types.gen'
import { notifyFilesChanged } from '../../files/ops'
import { TRASH, dirName, joinPath } from '../../files/paths'
import { withStepUp } from '../../files/stepUp'
import { type CopyRequest, startCopy } from '../../files/transferStore'
import { notify } from '../../notifications/notify'

// OpItem은 결과에서 고른 항목이다.
export interface OpItem {
  path: string
  name: string
  type: 'dir' | 'file'
  size: number
  badName?: boolean
}

// previewItemOf는 미리보기 창의 형식을 정하는 항목이다(files/openWith.ts의 resolveKind). 스캔은 링크를 따라가지 않으므로
// 결과의 파일은 일반 파일이다. 폴더는 열 형식이 없다.
export const previewItemOf = (it: OpItem) => ({ name: it.name, type: it.type, badName: it.badName, state: 'ok' as const })

export const itemOf = (dir: string, it: DiskUsageItem): OpItem | null =>
  it.type === 'small' ? null : { path: joinPath(dir, it.name), name: it.name, type: it.type, size: it.size, badName: it.badName }

// byParent는 항목을 든 폴더별로 나눈다.
export function byParent(items: readonly OpItem[]): Map<string, OpItem[]> {
  const out = new Map<string, OpItem[]>()
  for (const it of items) {
    const dir = dirName(it.path)
    const list = out.get(dir)
    if (list) list.push(it)
    else out.set(dir, [it])
  }
  return out
}

// MAX_CHECKS는 미리 권한을 보는 폴더 수다. 넘는 폴더는 작업할 때 서버가 확인하고, 하지 못한 항목으로 알린다.
const MAX_CHECKS = 16

// isRoot는 탐색기에 보이지 않는 폴더 dir에서 고른 항목이 공유 폴더 자신인지 본다(항목은 보이고 그 위는 보이지 않는다).
async function isRoot(items: readonly OpItem[], dir: string, signal: AbortSignal): Promise<boolean> {
  const item = items.find((i) => dirName(i.path) === dir)
  if (!item) return false
  try {
    await fetchFileInfo(item.path, signal)
    return true
  } catch {
    return false
  }
}

// blockedReason은 고른 항목을 다룰 수 없는 이유의 문구 키다. 다룰 수 있으면 null이다. 스캔한 때의 소유자로 짐작하지
// 않고 지금 그 폴더에 쓸 수 있는지 묻는다(ACL과 그룹 권한은 결과에 없다).
export async function blockedReason(items: readonly OpItem[], signal: AbortSignal): Promise<ParseKeys | null> {
  if (items.some((i) => i.badName)) return 'diskUsage.blocked.badName'
  const dirs = [...byParent(items).keys()].slice(0, MAX_CHECKS)
  for (const dir of dirs) {
    try {
      const info = await fetchFileInfo(dir, signal)
      if (info.shareReadOnly) return 'diskUsage.blocked.readOnly'
      if (info.access && !info.access.write) return 'diskUsage.blocked.denied'
    } catch (err) {
      if (signal.aborted || !(err instanceof ApiError)) return null
      if (err.code === 'outside_roots') return (await isRoot(items, dir, signal)) ? 'diskUsage.blocked.root' : 'diskUsage.blocked.outside'
      if (err.code === 'permission_denied') return 'diskUsage.blocked.denied'
      if (err.code === 'not_found' || err.code === 'not_dir') return 'diskUsage.blocked.gone'
      return null
    }
  }
  return null
}

// movedNames는 복사 작업이 온전히 복사한 이름이다. 복사하지 않은 특수 파일이 있으면 어느 항목인지 알 수 없으므로
// 모두 남긴다. 취소했거나 중간에 멈춘 작업도 모두 남긴다.
export function movedNames(job: { status: string; names: readonly string[]; failures: readonly { item: string }[]; skipped: number; error: unknown }): string[] {
  if (job.status !== 'done' && job.status !== 'failed') return []
  if (job.error || job.skipped > 0) return []
  const failed = new Set(job.failures.map((f) => f.item))
  return job.names.filter((n) => !failed.has(n))
}

// moveByCopy는 다른 디스크로 옮긴다: 복사한 뒤 온전히 복사한 원본만 휴지통으로 옮긴다. 파일 작업 목록(transferStore)이
// 이어서 하므로 창을 닫아도 끝까지 간다. 남긴 원본이 있으면 알린다.
export function moveByCopy(req: Omit<CopyRequest, 'onSettled'>, onMoved: (paths: string[]) => void): void {
  startCopy({
    ...req,
    onSettled: async (job, scope) => {
      const done: string[] = []
      for (const name of movedNames(job)) {
        const path = joinPath(job.dir, name)
        try {
          await withStepUp(scope, () => trashFile(path))
          done.push(path)
        } catch (err) {
          // 확인을 취소했거나 세션이 끝났으면 남은 것도 옮길 수 없다.
          if (err instanceof ApiError && (err.status === 401 || err.code === 'security_required')) break
        }
      }
      if (done.length > 0) {
        notifyFilesChanged({ dirs: [job.dir, TRASH], gone: done })
        onMoved(done)
      }
      const kept = job.names.length - done.length
      if (kept > 0 && job.status !== 'cancelled') notify({ code: 'filesMoveKept', level: 'warning', params: { count: kept } })
    },
  })
}
