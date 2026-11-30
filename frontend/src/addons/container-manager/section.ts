// 사이드바의 이미지·네트워크·볼륨 구역이 창과 주고받는 값. 구역 페이지(ImagesPage.tsx 등)는 자기 목록·조작·대화상자를
// 스스로 가지고, 창은 사이드바·머리글·작업 보기와 다른 구역으로 가는 길만 준다. 그래서 구역을 고칠 때 창
// (ContainerManagerWindow.tsx)을 고치지 않는다.
import type { ComposeProject, Job } from '../../api/types.gen'

// SectionKind는 구역 페이지로 그리는 사이드바 구역이다.
export type SectionKind = 'images' | 'networks' | 'volumes'

export const SECTION_KINDS: readonly SectionKind[] = ['images', 'networks', 'volumes']

// SectionInfo는 구역이 사이드바·머리글에 보일 값이다. count는 사이드바의 수, summary는 머리글 제목 옆의 한 줄이다
// (번역한 문구). 창은 구역을 떠나도 마지막 값을 사이드바에 남긴다.
export interface SectionInfo {
  count: number
  summary: string | null
}

// SectionTarget은 구역 페이지가 열 수 있는 다른 화면이다.
export type SectionTarget = { kind: 'projects' } | { kind: 'containers' } | { kind: SectionKind } | { kind: 'edit'; uuid: string }

export interface SectionPageProps {
  // active는 창이 보이고 이 구역이 열려 있는지다. 꺼져 있으면 주기 요청을 멈춘다.
  active: boolean
  // current는 진행 중인 이 창의 작업(compose 명령, 이미지 받기), other는 진행 중인 다른 서버 작업(시스템 업데이트 등)이다.
  // 그동안 상태를 바꾸는 조작은 백엔드가 거절하므로 막는다(컨테이너 보기와 같다).
  current: Job | null
  other: Job | null
  // workbench는 OMV 워크벤치 주소가 있는지다(워크벤치로 가는 링크를 보일지).
  workbench: boolean
  // projects는 compose 프로젝트 목록이다(이름으로 프로젝트를 찾아 편집기로 갈 때).
  projects: readonly ComposeProject[]
  // jobEndSeq는 창의 작업(compose 명령, 이미지 받기)이 끝나 창이 OMV·maru 캐시를 비운 뒤마다 오르는 수다(누가 시작한
  // 작업이든). 평소 주기가 긴 구역(이미지)은 이 값이 바뀌면 목록을 다시 받는다. 작업이 끝난 것만 보고 바로 받으면 캐시를
  // 비우기 전의 목록이 올 수 있다.
  jobEndSeq: number
  // onInfo는 사이드바의 수와 머리글 요약을 알린다. 목록을 받지 못했으면 null이다. 바뀌지 않는 함수이고 같은 값이면
  // 아무 일도 하지 않으므로 목록이 바뀔 때마다 effect에서 불러도 된다. 아래 함수들도 바뀌지 않는다(onShowJob은 진행 중인
  // 작업이 바뀔 때만).
  onInfo: (info: SectionInfo | null) => void
  // onJobStarted는 이 구역이 서버 백그라운드 작업을 시작했을 때 부른다. 창이 작업 보기를 연다.
  onJobStarted: (jobId: string) => void
  // onShowJob은 진행 중인 작업의 출력 보기다.
  onShowJob: () => void
  // onGo는 다른 화면으로 간다(편집 중인 내용이 있으면 창이 먼저 묻는다).
  onGo: (target: SectionTarget) => void
}
