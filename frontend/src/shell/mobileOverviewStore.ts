// 모바일 셸의 카드 개요가 열려 있는지. DOM에 의존하지 않아 node 환경에서 테스트한다.
// 열려 있는 동안 창 컴포넌트는 최소화되거나 가려진 창도 카드로 보이고(Window.tsx), 카드 자리와 애니메이션은
// MobileOverview.tsx가 창 요소에 직접 준다.
import { create } from 'zustand'

interface MobileOverviewState {
  open: boolean
  show: () => void
  close: () => void
}

export const useMobileOverviewStore = create<MobileOverviewState>((set) => ({
  open: false,
  show: () => set((s) => (s.open ? s : { open: true })),
  close: () => set((s) => (s.open ? { open: false } : s)),
}))

// OverviewExit는 개요를 닫는 방식이다. window는 그 창으로 바꾸고, back은 연 화면(맨 앞 창 또는 바탕화면)으로,
// desktop은 모든 창을 최소화하고 바탕화면으로 간다.
export type OverviewExit = { kind: 'window'; id: string } | { kind: 'back' } | { kind: 'desktop' }

// 지금 그려진 개요(MobileOverview.tsx)가 닫기 애니메이션과 함께 처리한다.
let exitHandler: ((exit: OverviewExit) => void) | null = null

// setOverviewExitHandler는 개요가 그려질 때 닫기 처리기를 둔다. 돌려준 함수로 지운다.
export function setOverviewExitHandler(handler: (exit: OverviewExit) => void): () => void {
  exitHandler = handler
  return () => {
    if (exitHandler === handler) exitHandler = null
  }
}

// exitOverview는 열린 개요를 닫는다(하단 바의 알약 등). 개요가 없으면 아무것도 하지 않는다.
export function exitOverview(exit: OverviewExit) {
  exitHandler?.(exit)
}
