// 컨테이너 관리자 창을 작업 보기로 열어 달라는 요청. 알림(출력 보기, 진행 중인 작업의 열기)이 창을 열기 전에 남기고
// 창이 읽는다. 창 상태에 앱별 내용을 두지 않으므로 모듈 저장소에 둔다(시스템 업데이트의 packages/nav.ts와 같다).
import { create } from 'zustand'

interface ContainerManagerNav {
  // jobId는 작업 보기에서 보일 작업이다.
  jobId: string | null
  // seq는 요청마다 늘어난다. 창이 이미 열려 있어도 다시 작업 보기로 바꾼다.
  seq: number
  showJob: (jobId: string | null) => void
}

export const useContainerManagerNav = create<ContainerManagerNav>()((set) => ({
  jobId: null,
  seq: 0,
  showJob: (jobId) => set((s) => ({ jobId, seq: s.seq + 1 })),
}))
