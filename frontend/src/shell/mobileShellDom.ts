// 모바일 셸 설정을 이 브라우저에 저장하고 기기 화면 크기를 지켜본다(DOM·localStorage).
// 모바일 셸인 동안에는 브라우저 창(가상 키보드, 가로 화면)도 지켜보고 viewport 메타를 바꾼다.
// 컴포넌트와 main.tsx에서만 import한다. 판단은 mobileShell.ts, 상태는 mobileShellStore.ts에 있다.
import {
  type Baseline,
  type MobileShellSetting,
  type ViewportSample,
  isLandscape,
  keyboardState,
  mobileShellSettingOf,
  nextBaseline,
} from './mobileShell'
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
  watchViewport()
}

// 모바일 셸의 viewport 메타. 가상 키보드가 레이아웃 높이를 줄이게 하고(interactive-widget, 따르지 않는 브라우저는
// visualViewport로 맞춘다), 노치·둥근 모서리 아래까지 그린 뒤 안전 영역(env(safe-area-inset-*))만큼 셸을 줄인다
// (viewport-fit). 데스크톱 셸에서는 원래 값으로 돌려 태블릿의 키보드가 창 영역을 줄이지 않게 한다.
const MOBILE_VIEWPORT_EXTRA = ', viewport-fit=cover, interactive-widget=resizes-content'

// 입력칸에 포커스가 있는지. 안을 알 수 없는 iframe(애드온 패키지 화면)도 입력 중일 수 있는 것으로 본다.
function editing(): boolean {
  const el = document.activeElement
  if (!(el instanceof HTMLElement)) return false
  if (el.isContentEditable || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true
  if (el instanceof HTMLIFrameElement) return true
  if (!(el instanceof HTMLInputElement)) return false
  return !['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'].includes(el.type)
}

function sample(): ViewportSample {
  const vv = window.visualViewport
  return {
    layoutWidth: window.innerWidth,
    layoutHeight: window.innerHeight,
    visualHeight: vv?.height ?? window.innerHeight,
    visualTop: vv?.offsetTop ?? 0,
  }
}

// browserUiHeight는 브라우저 UI(주소 표시줄, 하단 도구 막대)가 접히고 펴지는 높이(100lvh - 100svh)다. 보이지 않는
// 측정 요소(Desktop.css의 .viewport-probe)를 처음 잴 때 만들어 둔다.
let uiProbe: HTMLElement | null = null
function browserUiHeight(): number {
  if (!uiProbe) {
    uiProbe = document.createElement('div')
    uiProbe.className = 'viewport-probe'
    uiProbe.setAttribute('aria-hidden', 'true')
    document.body.append(uiProbe)
  }
  return Math.round(uiProbe.getBoundingClientRect().height)
}

// watchViewport는 모바일 셸인 동안 브라우저 창을 재서 키보드·가로 화면 상태와 CSS 변수(--viewport-top,
// --keyboard-inset, Desktop.css가 셸을 줄인다)를 맞춘다. 모바일 셸이 꺼지면 모두 되돌린다.
function watchViewport() {
  const root = document.documentElement
  const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]')
  const baseContent = meta?.content ?? ''
  let baseline: Baseline | null = null
  let frame = 0

  const measure = () => {
    frame = 0
    if (!useMobileShellStore.getState().mobile) return
    const v = sample()
    const typing = editing()
    baseline = nextBaseline(baseline, v.layoutWidth, v.layoutHeight, typing ? null : browserUiHeight())
    const kb = keyboardState(v, baseline.height, typing, baseline.browserUi)
    root.style.setProperty('--viewport-top', `${kb.top}px`)
    root.style.setProperty('--keyboard-inset', `${kb.inset}px`)
    useMobileShellStore.getState().setViewport(kb.open, isLandscape(v.layoutWidth, baseline.height))
  }
  // 키보드는 포커스가 바뀐 뒤 크기 변화와 함께 열리고 닫히므로, 여러 이벤트를 한 프레임에 한 번만 잰다.
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(measure)
  }

  const apply = (mobile: boolean) => {
    if (meta) meta.content = mobile ? baseContent + MOBILE_VIEWPORT_EXTRA : baseContent
    if (mobile) {
      baseline = null
      measure()
      return
    }
    root.style.removeProperty('--viewport-top')
    root.style.removeProperty('--keyboard-inset')
    useMobileShellStore.getState().setViewport(false, false)
  }

  window.addEventListener('resize', schedule)
  window.visualViewport?.addEventListener('resize', schedule)
  window.visualViewport?.addEventListener('scroll', schedule)
  document.addEventListener('focusin', schedule)
  document.addEventListener('focusout', schedule)
  apply(useMobileShellStore.getState().mobile)
  useMobileShellStore.subscribe((s, prev) => {
    if (s.mobile !== prev.mobile) apply(s.mobile)
  })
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
