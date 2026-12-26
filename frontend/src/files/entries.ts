// 파일 작업(삭제, 휴지통, 옮기기, 복사)을 할 항목. 탐색기 목록의 항목은 모두 한 폴더에 있지만 검색 결과는 여러 폴더에
// 흩어져 있으므로 이름 대신 경로로 둔다. DOM에 의존하지 않아 node 환경에서 테스트한다.
import type { FileItem, TrashVolume } from '../api/types.gen'
import { type DropMode, dropMode } from './copyJobs'
import { TRASH, dirName, joinPath } from './paths'

export interface Entry {
  path: string
  name: string
  type: FileItem['type']
  // label은 확인 대화상자, 진행 배너, 실패 안내에 보이는 이름이다. 검색 결과는 같은 이름이 여러 폴더에 있을 수 있어
  // 위치를 붙인다.
  label: string
}

// entriesIn은 폴더 dir의 목록 항목이다. 없어졌거나 이름이 UTF-8이 아닌 항목은 경로로 가리킬 수 없으므로 뺀다.
export function entriesIn(dir: string, items: readonly FileItem[]): Entry[] {
  return items
    .filter((i) => i.state !== 'gone' && !i.badName)
    .map((i) => ({ path: joinPath(dir, i.name), name: i.name, type: i.type, label: i.name }))
}

// byParent는 항목을 든 폴더별로 나눈다(폴더가 처음 나온 순서).
export function byParent<T extends { path: string }>(items: readonly T[]): Map<string, T[]> {
  const out = new Map<string, T[]>()
  for (const it of items) {
    const dir = dirName(it.path)
    const list = out.get(dir)
    if (list) list.push(it)
    else out.set(dir, [it])
  }
  return out
}

// hasAncestor는 path를 품은 폴더가 paths에 있는지다(path 자신은 보지 않는다).
function hasAncestor(path: string, paths: ReadonlySet<string>): boolean {
  for (let p = path; p !== '/'; ) {
    p = dirName(p)
    if (paths.has(p)) return true
  }
  return false
}

// topmost는 함께 고른 폴더 안에 있는 항목을 뺀 것이다. 폴더를 옮기거나 지우면 그 안의 항목도 함께 가므로 따로 하면 없는
// 항목이 된다.
export function topmost<T extends { path: string }>(items: readonly T[]): T[] {
  const paths = new Set(items.map((i) => i.path))
  return items.filter((i) => !hasAncestor(i.path, paths))
}

// without은 없어진 경로(gone)와 그 아래의 항목을 뺀 것이다. 뺄 것이 없으면 받은 배열을 그대로 돌려준다.
export function without<T extends { path: string }>(items: readonly T[], gone: ReadonlySet<string>): readonly T[] {
  if (gone.size === 0) return items
  const left = items.filter((i) => !gone.has(i.path) && !hasAncestor(i.path, gone))
  return left.length === items.length ? items : left
}

// EntriesDrop은 여러 폴더의 항목을 놓을 때 할 일이다. mixed는 같은 디스크의 항목은 옮기고 다른 디스크의 항목은 복사한다.
export type EntriesDrop = DropMode | 'mixed'

// entriesDrop은 dirs(항목을 든 폴더들)의 항목을 target에 놓을 때 할 일이다. 이미 target에 있는 항목은 그대로 두므로 보지
// 않는다. 한 폴더라도 할 수 없으면(쓸 수 없는 폴더에서 옮기기) null이다.
export function entriesDrop(
  volumes: readonly TrashVolume[] | null,
  dirs: Iterable<string>,
  target: string,
  writable: (dir: string) => boolean,
): EntriesDrop | null {
  let out: EntriesDrop | null = null
  for (const dir of dirs) {
    if (dir === target) continue
    const mode = dropMode(volumes, dir, target, TRASH, writable(dir))
    if (mode === null) return null
    out = out === null || out === mode ? mode : 'mixed'
  }
  return out
}
