// 미리보기 창이 보이는 파일. 창 하나를 다시 쓰므로 파일 탐색기가 고른 파일을 여기에 두고 창을 연다(이미 열려 있으면
// 앞으로 가져온다). 창 상태(windows/store.ts)에는 앱별 내용을 두지 않으므로 파일 작업(transferStore.ts)처럼 모듈
// 저장소에 둔다. DOM에 의존하지 않아 node 환경에서 테스트한다.
import { create } from 'zustand'
import type { Size } from '../windows/geometry'
import { useWindowStore } from '../windows/store'
import { type FolderView, NAME_ORDER, type ViewerFile } from './siblings'

export interface ViewerTarget extends ViewerFile {
  // view는 이전·다음 파일로 넘기는 순서다.
  view: FolderView
  // seq는 열 때마다 바뀐다(같은 파일을 다시 열면 내용을 다시 받는다).
  seq: number
}

interface ViewerState {
  target: ViewerTarget | null
}

export const useViewerStore = create<ViewerState>()(() => ({ target: null }))

let seq = 0

// openViewer는 미리보기 창에 파일을 보인다. bounds는 창을 열 데스크톱 영역 크기다. view는 탐색기 목록에서 열었을 때 그
// 목록의 정렬과 찾기다(없으면 폴더의 이름순으로 넘긴다).
export function openViewer(file: ViewerFile, bounds: Size, view: FolderView = NAME_ORDER) {
  useViewerStore.setState({ target: { ...file, view, seq: ++seq } })
  useWindowStore.getState().open('viewer', bounds)
}

// turnTo는 열린 창에서 이전·다음 파일로 넘긴다(순서는 그대로 둔다).
export function turnTo(file: ViewerFile) {
  useViewerStore.setState((s) => (s.target ? { target: { ...file, view: s.target.view, seq: ++seq } } : s))
}
