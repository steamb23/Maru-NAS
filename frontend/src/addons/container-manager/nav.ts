// 컨테이너 관리자 창을 특정 화면으로 열어 달라는 요청. 알림(출력 보기, 진행 중인 작업의 열기)은 작업 보기를, 컨테이너 앱의
// "컨테이너 관리자에서 열기"는 컨테이너 보기를 창을 열기 전에 남기고 창이 읽는다. 창 상태에 앱별 내용을 두지 않으므로 모듈
// 저장소에 둔다(시스템 업데이트의 packages/nav.ts와 같다).
import { create } from 'zustand'
import type { SectionKind } from './section'

// NavSection은 사이드바 구역으로 여는 요청이다.
export type NavSection = 'containers' | SectionKind

interface ContainerManagerNav {
  // jobId는 작업 보기에서 보일 작업이다. section이 있으면 쓰지 않는다.
  jobId: string | null
  // section이 있으면 작업 보기 대신 그 구역을 연다.
  section: NavSection | null
  // seq는 요청마다 늘어난다. 창이 이미 열려 있어도 다시 그 화면으로 바꾼다.
  seq: number
  showJob: (jobId: string | null) => void
  showSection: (section: NavSection) => void
}

export const useContainerManagerNav = create<ContainerManagerNav>()((set) => ({
  jobId: null,
  section: null,
  seq: 0,
  showJob: (jobId) => set((s) => ({ jobId, section: null, seq: s.seq + 1 })),
  showSection: (section) => set((s) => ({ jobId: null, section, seq: s.seq + 1 })),
}))
