// 모바일 셸의 브라우저 뒤로 가기(DOM). 열린 층마다 기록 항목을 하나씩 쌓고, 뒤로 가기(popstate)가 오면 맨 위 층을
// 닫는다. 단추 등으로 층이 닫히면 그만큼 기록을 되돌린다(history.go). 계산은 backStack.ts에 있다.
// 컴포넌트와 main.tsx에서만 import한다.
//
// 층은 컴포넌트가 열려 있는 동안 useBackLayer로 등록한다. 등록은 그 층을 연 누르기의 커밋(layout effect) 안에서
// 일어나고, 기록은 같은 작업의 microtask에서 한 번에 맞춘다(한 번의 누르기로 층이 닫히고 열리면 기록을 건드리지
// 않는다). 사용자 입력 없이 쌓은 항목은 브라우저가 뒤로 가기에서 건너뛸 수 있으므로, 쌓기는 누르기에서만 일어나게 한다.
import { useLayoutEffect, useRef } from 'react'
import {
  type BackLayer,
  addLayer,
  depthOf,
  desiredDepth,
  historyStep,
  layersToClose,
  removeLayer,
} from './backStack'
import { useMobileShellStore } from './mobileShellStore'

interface Layer extends BackLayer {
  close: () => void
}

let layers: Layer[] = []
// 페이지 자신의 항목 위에 지금 둔 기록 항목 수. 되돌리기(history.go)를 부르면 끝나기 전에 미리 줄여 둔다.
let current = 0
let nextId = 1
let scheduled = false

function sync() {
  scheduled = false
  const { push, back } = historyStep(current, desiredDepth(layers, useMobileShellStore.getState().mobile))
  for (let i = 0; i < push; i++) {
    current += 1
    history.pushState({ maruBack: current }, '')
  }
  if (back > 0) {
    current -= back
    history.go(-back)
  }
}

function schedule() {
  if (scheduled) return
  scheduled = true
  queueMicrotask(sync)
}

// 뒤로 가기(또는 우리가 부른 history.go)로 항목을 옮겼다. 우리가 되돌린 것이면 이미 current가 맞으므로 닫을 층이 없다.
function onPopState(e: PopStateEvent) {
  const depth = depthOf(e.state)
  if (depth < current) {
    for (const layer of layersToClose(layers, current - depth)) {
      layer.closing = true
      layer.close()
    }
  }
  current = depth
  // 닫지 못한 층(사용자가 닫을 수 없는 대화상자)이 있으면 다시 쌓고, 앞으로 가기로 남은 항목은 되돌린다.
  schedule()
}

// initBackHistory는 뒤로 가기를 지켜보기 시작한다. main.tsx가 첫 그림 전에 한 번 부른다. 새로 고치기 전에 쌓은 항목이
// 남아 있으면(열린 층은 없다) 되돌린다.
export function initBackHistory() {
  current = depthOf(history.state)
  window.addEventListener('popstate', onPopState)
  useMobileShellStore.subscribe((s, prev) => {
    if (s.mobile !== prev.mobile) schedule()
  })
  schedule()
}

// useBackLayer는 open인 동안 뒤로 가기로 닫을 층을 등록한다. close는 그 층을 닫는다(Esc와 같은 길). base는 바닥 층
// (보이는 창)이다. 모바일 셸이 아니면 등록해도 기록을 쌓지 않는다.
export function useBackLayer(open: boolean, close: () => void, base = false) {
  const closeRef = useRef(close)
  useLayoutEffect(() => {
    closeRef.current = close
  })
  useLayoutEffect(() => {
    if (!open) return
    const layer: Layer = { id: nextId++, base, closing: false, close: () => closeRef.current() }
    layers = addLayer(layers, layer)
    schedule()
    return () => {
      layers = removeLayer(layers, layer.id)
      schedule()
    }
  }, [open, base])
}
