// 모바일 셸 설정을 이 브라우저에 저장하고 기기 화면 크기를 지켜본다(DOM·localStorage).
// 컴포넌트와 main.tsx에서만 import한다. 판단은 mobileShell.ts, 상태는 mobileShellStore.ts에 있다.
import { type MobileShellSetting, mobileShellSettingOf } from './mobileShell'
import { useMobileShellStore } from './mobileShellStore'

const SETTING_KEY = 'maru.mobileShell'

function readSetting(): MobileShellSetting {
  try {
    return mobileShellSettingOf(localStorage.getItem(SETTING_KEY))
  } catch {
    return mobileShellSettingOf(null)
  }
}

// screenSize는 기기 화면 크기다(CSS 픽셀). 브라우저 창 크기와 달리 가상 키보드나 창 크기 조절로 바뀌지 않는다.
function screenSize() {
  return { width: window.screen.width, height: window.screen.height }
}

// initMobileShell은 저장된 설정과 기기 화면으로 저장소를 채우고, 화면이 바뀌면(회전, 외부 화면으로 옮김) 다시 잰다.
// main.tsx가 첫 그림 전에 한 번 부른다(데스크톱 셸이 잠깐 보였다가 바뀌지 않게).
export function initMobileShell() {
  const store = useMobileShellStore.getState()
  store.setSetting(readSetting())
  store.setScreen(screenSize())
  const remeasure = () => useMobileShellStore.getState().setScreen(screenSize())
  window.addEventListener('resize', remeasure)
  window.addEventListener('orientationchange', remeasure)
}

// saveMobileShellSetting은 설정을 바꾸고 이 브라우저에 저장한다. 저장하지 못해도(사생활 보호 모드 등) 이 탭에는 적용한다.
export function saveMobileShellSetting(setting: MobileShellSetting) {
  useMobileShellStore.getState().setSetting(setting)
  try {
    localStorage.setItem(SETTING_KEY, setting)
  } catch {
    // 저장하지 못하면 새로 고칠 때 기본값(자동)으로 돌아간다.
  }
}
