// 미리보기 창의 이전·다음 파일. 지금 파일이 든 폴더의 목록(백엔드 /api/files/list, 탐색기 창과 같은 목록을 함께 쓴다)에서
// 탐색기가 보이던 순서대로 앞뒤로 훑어 미리볼 수 있는 파일을 찾는다. 폴더와 미리볼 수 없는 파일은 건너뛴다. 큰 폴더에서도
// 가볍게 이름만 받고, 이름만으로 파일인지 모르는 항목(링크)을 만났을 때만 정보를 받는다. DOM에 의존하지 않아 node
// 환경에서 테스트한다.
import { ApiError, type ListingRange, fetchListingRange, findInListing, openListing, prepareListing } from '../api/client'
import type { FileItem, OpenWithRule } from '../api/types.gen'
import type { PreviewKind } from '../files/kinds'
import { resolveKind } from '../files/openWith'
import { baseName, dirName, joinPath } from '../files/paths'

// FolderView는 넘기는 순서다(탐색기 목록의 정렬과 찾기).
export type FolderView = Pick<ListingRange, 'sort' | 'desc' | 'query'>

// NAME_ORDER는 탐색기 목록에서 열지 않은 파일(검색 결과, 디스크 용량 분석)의 순서다.
export const NAME_ORDER: FolderView = { sort: 'name', desc: false, query: '' }

export interface ViewerFile {
  path: string
  name: string
  kind: PreviewKind
}

export interface Siblings {
  prev: ViewerFile | null
  next: ViewerFile | null
}

export const NO_SIBLINGS: Siblings = { prev: null, next: null }

// NAMES_PAGE는 이름만 한 번에 받는 수, INFO_PAGE는 정보와 함께 받는 수다.
const NAMES_PAGE = 200
const INFO_PAGE = 50
// TRIES는 목록이 사라졌을 때(다른 창이 같은 폴더를 새로 읽음) 다시 열어 보는 횟수다.
const TRIES = 3

const hasCode = (err: unknown, code: string) => err instanceof ApiError && err.code === code

// findSiblings는 path의 이전·다음 파일이다. 지금 파일이 목록에 없으면(지워졌거나 이름이 바뀜) 둘 다 없다.
export async function findSiblings(path: string, view: FolderView, rules: readonly OpenWithRule[], signal: AbortSignal): Promise<Siblings> {
  for (let tries = 1; ; tries++) {
    try {
      return await search(path, view, rules, signal)
    } catch (err) {
      if (signal.aborted || tries >= TRIES || !hasCode(err, 'listing_expired')) throw err
    }
  }
}

async function search(path: string, view: FolderView, rules: readonly OpenWithRule[], signal: AbortSignal): Promise<Siblings> {
  const dir = dirName(path)
  const { id } = await openListing(dir, false, signal)
  const at = await indexOf(id, baseName(path), view, signal)
  if (at < 0) return NO_SIBLINGS
  const scan = (step: 1 | -1) => scanFrom(id, dir, at, step, view, rules, signal)
  return { prev: await scan(-1), next: await scan(1) }
}

// indexOf는 보기에서 이름의 자리다. 날짜·크기순인데 새로 받은 목록이라 정보가 모자라면 다 읽은 뒤 다시 찾는다.
async function indexOf(id: string, name: string, view: FolderView, signal: AbortSignal): Promise<number> {
  try {
    return await findInListing(id, name, view, signal)
  } catch (err) {
    if (!hasCode(err, 'sort_pending')) throw err
  }
  for (;;) {
    const r = await prepareListing(id, signal)
    signal.throwIfAborted()
    if (r.filled >= r.total) break
  }
  return findInListing(id, name, view, signal)
}

// scanFrom은 at에서 step 쪽으로 가장 가까운 미리볼 수 있는 파일이다.
async function scanFrom(
  id: string,
  dir: string,
  at: number,
  step: 1 | -1,
  view: FolderView,
  rules: readonly OpenWithRule[],
  signal: AbortSignal,
): Promise<ViewerFile | null> {
  const items = new Map<number, FileItem>()
  // load는 i부터 step 쪽으로 최대 count개를 받는다.
  const load = async (i: number, count: number, namesOnly: boolean) => {
    const offset = step > 0 ? i : Math.max(0, i - count + 1)
    const page = await fetchListingRange(id, { ...view, offset, limit: step > 0 ? count : i - offset + 1, namesOnly }, signal)
    page.items.forEach((it, k) => items.set(offset + k, it))
  }
  // unsure는 정보를 받아야 미리볼 수 있는지 아는 항목이다(링크, 종류를 주지 않는 파일시스템의 항목).
  const unsure = (it: FileItem) =>
    it.state === 'pending' && (it.type === 'symlink' || it.type === 'unknown') && resolveKind({ ...it, type: 'file' }, rules) !== null
  for (let i = at + step; i >= 0; i += step) {
    if (!items.has(i)) await load(i, NAMES_PAGE, true)
    let it = items.get(i)
    if (it && unsure(it)) {
      await load(i, INFO_PAGE, false)
      it = items.get(i)
    }
    if (!it) return null
    const kind = resolveKind(it, rules)
    if (kind) return { path: joinPath(dir, it.name), name: it.name, kind }
  }
  return null
}

// StepKey는 넘기는 키를 정할 때 보는 키보드 사건의 일부다.
type StepKey = Pick<KeyboardEvent, 'key' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'defaultPrevented'>

// stepOfKey는 ←/→가 넘길 방향이다. 넘기는 키가 아니면 0이다. 재생기(<video>, <audio>)에 포커스가 있으면 ←/→는 재생
// 위치를 옮기는 키라 넘기지 않는다.
export function stepOfKey(e: StepKey, tagName: string): -1 | 0 | 1 {
  if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return 0
  if (tagName === 'VIDEO' || tagName === 'AUDIO') return 0
  return e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0
}
