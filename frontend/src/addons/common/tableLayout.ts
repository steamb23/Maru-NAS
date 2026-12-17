// 애드온 표(DataTable)의 열 너비 계산. DOM에 의존하지 않아 node 환경에서 테스트한다.
//
// 열 하나(flex)가 남는 너비를 쓰고 나머지는 px로 정한 너비를 쓴다. 경계를 끌면 양쪽 열만 바뀌고 표 전체 너비는
// 그대로이므로, 행 끝의 단추가 표 밖으로 밀리지 않는다.

export interface ColumnSize {
  id: string
  // width는 기본 너비다. flex 열이면 남는 너비를 쓰므로 쓰지 않는다.
  width?: number
  // min은 줄일 수 있는 한계다. 좁은 표에서도 이보다 줄이지 않는다.
  min?: number
  // flex는 남는 너비를 쓰는 열이다(표마다 하나).
  flex?: boolean
  // fixed는 너비를 바꿀 수 없는 열이다(고르기 상자, 행 끝의 단추).
  fixed?: boolean
  // hideBelow는 표 영역이 이 너비(px)보다 좁으면 열을 숨긴다는 뜻이다.
  hideBelow?: number
}

export type ColumnWidths = Readonly<Record<string, number>>

export const DEFAULT_MIN = 56
export const MAX_WIDTH = 2000

export const minOf = (c: ColumnSize): number => (c.fixed ? (c.width ?? DEFAULT_MIN) : (c.min ?? DEFAULT_MIN))

// visibleColumns는 너비가 area인 표 영역에 보이는 열이다. 아직 재지 않았으면(0) 모두 보인다.
export function visibleColumns<C extends ColumnSize>(columns: readonly C[], area: number): C[] {
  return columns.filter((c) => area <= 0 || c.hideBelow === undefined || area >= c.hideBelow)
}

// wanted는 열 하나가 원하는 너비다. 저장한 값이 지금 한계를 벗어나면 맞춘다.
function wanted(c: ColumnSize, stored: ColumnWidths): number {
  if (c.flex || c.fixed) return minOf(c)
  return Math.min(MAX_WIDTH, Math.max(minOf(c), stored[c.id] ?? c.width ?? DEFAULT_MIN))
}

// fitColumns는 보이는 열의 너비다. space는 표가 쓸 수 있는 너비다. 남으면 flex 열이 쓰고, 모자라면 바꿀 수 있는 열을
// 최소 너비까지 고르게 줄인다. 그래도 모자라면 합이 space보다 커서 표가 가로로 스크롤된다.
export function fitColumns(columns: readonly ColumnSize[], stored: ColumnWidths, space: number): number[] {
  const widths = columns.map((c) => wanted(c, stored))
  const left = space - widths.reduce((a, b) => a + b, 0)
  if (space <= 0 || left === 0) return widths
  if (left > 0) {
    const flex = columns.findIndex((c) => c.flex)
    if (flex >= 0) widths[flex] += left
    return widths
  }
  const slack = columns.map((c, i) => widths[i] - minOf(c))
  const total = slack.reduce((a, b) => a + b, 0)
  const ratio = total > 0 ? Math.min(1, -left / total) : 0
  // 올림이면 합이 space를 넘지 않는다.
  return widths.map((w, i) => Math.max(minOf(columns[i]), w - Math.ceil(slack[i] * ratio)))
}

// canResize는 index번째 열의 오른쪽 경계를 끌 수 있는지다. 양쪽에 바꿀 수 있는 열이 있어야 한다.
export function canResize(columns: readonly ColumnSize[], index: number): boolean {
  return !columns[index].fixed && columns.slice(index + 1).some((c) => !c.fixed)
}

// resizeColumns는 index번째 열의 오른쪽 경계를 dx만큼 옮긴 너비다. 옮기는 쪽의 가까운 열부터 최소 너비까지 줄이고,
// 줄인 만큼만 반대쪽 열을 넓힌다(합이 그대로다).
export function resizeColumns(columns: readonly ColumnSize[], widths: readonly number[], index: number, dx: number): number[] {
  const out = [...widths]
  const right = columns.map((_, i) => i).filter((i) => i > index && !columns[i].fixed)
  const left = columns.map((_, i) => i).filter((i) => i <= index && !columns[i].fixed).reverse()
  const [grow, shrink] = dx > 0 ? [left[0], right] : [right[0], left]
  if (grow === undefined) return out
  let need = Math.round(Math.abs(dx))
  // 넓히는 열이 한계를 넘지 않게 한다. flex 열은 한계가 없다(창 너비를 따른다).
  if (!columns[grow].flex) need = Math.min(need, Math.max(0, MAX_WIDTH - out[grow]))
  for (const i of shrink) {
    const take = Math.min(need, Math.max(0, out[i] - minOf(columns[i])))
    out[i] -= take
    out[grow] += take
    need -= take
  }
  return out
}

// changedWidths는 끌기가 끝난 뒤 저장할 너비다. 바뀐 열만 담고 flex 열은 담지 않는다. 표가 좁아 열을 줄여 그린
// 상태였으면(저장한 값과 다르면) 보이는 너비를 모두 담아, 놓는 순간 다시 계산돼 움직이지 않게 한다.
export function changedWidths(columns: readonly ColumnSize[], stored: ColumnWidths, before: readonly number[], after: readonly number[]): ColumnWidths {
  const squeezed = columns.some((c, i) => !c.flex && before[i] !== wanted(c, stored))
  const out: Record<string, number> = { ...stored }
  let changed = false
  columns.forEach((c, i) => {
    if (c.flex || c.fixed || (before[i] === after[i] && !squeezed)) return
    if (before[i] !== after[i]) changed = true
    out[c.id] = after[i]
  })
  // flex 열만 바뀌는 일은 없다(다른 열이 같은 만큼 바뀐다).
  return changed ? out : stored
}

// withoutWidths는 index번째 열의 오른쪽 경계 양쪽 열을 기본 너비로 되돌린 저장값이다.
export function withoutWidths(columns: readonly ColumnSize[], stored: ColumnWidths, index: number): ColumnWidths {
  const next = columns.findIndex((c, i) => i > index && !c.fixed)
  const drop = new Set([columns[index]?.id, columns[next]?.id])
  return Object.fromEntries(Object.entries(stored).filter(([id]) => !drop.has(id)))
}
