// 다른 앱이 파일 탐색기의 새 창을 특정 폴더에서 연다(디스크 용량 분석의 "탐색기에서 열기"). 창 상태(windows/store.ts)에는
// 앱별 내용을 두지 않으므로 모듈에 창 id별로 두고, 새 창이 처음 그릴 때 읽는다. 다른 방법으로 연 창은 원래대로 처음
// 폴더에서 시작한다.
import type { Size } from '../windows/geometry'
import { useWindowStore } from '../windows/store'

export interface FilesStart {
  path: string
  // select는 폴더를 연 뒤 고를 항목의 이름이다.
  select?: string
}

const starts = new Map<string, FilesStart>()

// openFilesAt은 파일 탐색기 새 창을 start에서 연다. 파일 탐색기에서 볼 수 없는 폴더면 창이 처음 폴더를 보인다.
export function openFilesAt(start: FilesStart, bounds: Size): void {
  const id = useWindowStore.getState().open('files', bounds)
  starts.set(id, start)
}

// filesStartOf는 창이 시작할 곳이다. 개발 모드에서 두 번 불리므로 읽기만 하고, 창이 닫히면 지운다.
export function filesStartOf(windowId: string | undefined): FilesStart | null {
  return (windowId && starts.get(windowId)) || null
}

useWindowStore.subscribe((s) => {
  for (const id of starts.keys()) if (!s.windows.some((w) => w.id === id)) starts.delete(id)
})
