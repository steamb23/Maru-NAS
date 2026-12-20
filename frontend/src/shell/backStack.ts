// 모바일 셸에서 브라우저 뒤로 가기로 닫을 층(창, 개요, "모든 앱", 알림 센터, 메뉴, 대화상자, 사이드바 메뉴)의 목록과,
// 그 수에 맞출 브라우저 기록 항목 수를 계산한다(DOM 없음). 기록과 층 등록은 backHistory.ts가 한다.
//
// 층마다 기록 항목을 하나씩 둔다. 뒤로 가기가 오면 맨 위 층을 닫고, 단추 등으로 층이 닫히면 그만큼 기록을 되돌린다.
// 창 사이 전환은 층 수를 바꾸지 않으므로 기록을 쌓지 않는다.

export interface BackLayer {
  id: number
  // 바닥 층(보이는 창). 나중에 열려도 다른 층 아래에 둔다.
  base: boolean
  // 뒤로 가기로 닫기를 요청했고 아직 닫히는 중이다(닫는 애니메이션 등). 기록 항목은 이미 쓰였으므로 세지 않는다.
  closing: boolean
}

// addLayer는 층을 맨 위에 더한다. 바닥 층은 다른 층 아래(바닥 층끼리는 연 순서)에 넣는다.
export function addLayer<T extends BackLayer>(layers: readonly T[], layer: T): T[] {
  if (!layer.base) return [...layers, layer]
  const i = layers.findIndex((l) => !l.base)
  return i < 0 ? [...layers, layer] : [...layers.slice(0, i), layer, ...layers.slice(i)]
}

export function removeLayer<T extends BackLayer>(layers: readonly T[], id: number): T[] {
  return layers.filter((l) => l.id !== id)
}

// desiredDepth는 페이지 자신의 항목 위에 둘 기록 항목 수다. 모바일 셸이 아니면 두지 않는다.
export function desiredDepth(layers: readonly BackLayer[], enabled: boolean): number {
  return enabled ? layers.filter((l) => !l.closing).length : 0
}

// historyStep은 지금 둔 항목 수(current)를 원하는 수에 맞추려면 몇 개를 쌓고(push) 몇 개를 되돌릴지(back)다.
export function historyStep(current: number, desired: number): { push: number; back: number } {
  return desired > current ? { push: desired - current, back: 0 } : { push: 0, back: current - desired }
}

// layersToClose는 뒤로 가기로 기록 항목 count개가 쓰였을 때 닫을 층이다. 맨 위부터, 이미 닫히는 층은 빼고 고른다.
export function layersToClose<T extends BackLayer>(layers: readonly T[], count: number): T[] {
  return layers
    .filter((l) => !l.closing)
    .reverse()
    .slice(0, Math.max(0, count))
}

// depthOf는 기록 항목의 state에서 그 항목이 몇 번째 층의 것인지 읽는다. 페이지 자신의 항목(다른 state)은 0이다.
export function depthOf(state: unknown): number {
  if (typeof state !== 'object' || state === null) return 0
  const depth = (state as { maruBack?: unknown }).maruBack
  return typeof depth === 'number' && Number.isInteger(depth) && depth > 0 ? depth : 0
}
