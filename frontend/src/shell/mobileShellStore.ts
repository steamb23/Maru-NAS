// 모바일 셸을 쓸지 정하는 저장소. DOM에 의존하지 않아 node 환경에서 테스트한다.
//
// 설정(자동·항상·끄기)은 이 브라우저의 편의 설정이라 서버에 저장하지 않고 localStorage에 둔다(mobileShellDom.ts).
// 기기 화면 크기도 mobileShellDom.ts가 재서 넣는다. mobile은 두 값으로 계산한 결과다.
// keyboard(가상 키보드가 열림)와 landscape(하단 바 대신 왼쪽 레일)는 모바일 셸인 동안 mobileShellDom.ts가 브라우저 창을
// 재서 넣는다(판단은 mobileShell.ts의 keyboardState·isLandscape). 모바일 셸이 아니면 늘 false다.
import { create } from 'zustand'
import type { Size } from '../windows/geometry'
import { DEFAULT_MOBILE_SHELL_SETTING, type MobileShellSetting, usesMobileShell } from './mobileShell'

interface MobileShellState {
  setting: MobileShellSetting
  screen: Size
  mobile: boolean
  keyboard: boolean
  landscape: boolean
  // setSetting은 설정을 바꾼다. 저장은 부르는 쪽(mobileShellDom.ts의 saveMobileShellSetting)이 한다.
  setSetting: (setting: MobileShellSetting) => void
  setScreen: (screen: Size) => void
  setViewport: (keyboard: boolean, landscape: boolean) => void
}

export const useMobileShellStore = create<MobileShellState>((set) => ({
  setting: DEFAULT_MOBILE_SHELL_SETTING,
  screen: { width: 0, height: 0 },
  mobile: false,
  keyboard: false,
  landscape: false,
  setViewport: (keyboard, landscape) =>
    set((s) => (s.keyboard === keyboard && s.landscape === landscape ? s : { keyboard, landscape })),
  setSetting: (setting) => set((s) => ({ setting, mobile: usesMobileShell(setting, s.screen) })),
  setScreen: (screen) =>
    set((s) =>
      s.screen.width === screen.width && s.screen.height === screen.height
        ? s
        : { screen, mobile: usesMobileShell(s.setting, screen) },
    ),
}))

// isMobileShell은 지금 모바일 셸인지다. 컴포넌트 밖(창 크기 측정 콜백 등)에서 읽는다.
export function isMobileShell(): boolean {
  return useMobileShellStore.getState().mobile
}
