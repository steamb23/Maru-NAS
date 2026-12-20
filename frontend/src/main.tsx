import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { i18nReady } from './i18n'
import './index.css'
import App from './App.tsx'
import { applyTheme, readThemeHint } from './appearance/dom'
import { initBackHistory } from './shell/backHistory'
import { initMobileShell } from './shell/mobileShellDom'

// 서버 응답을 기다리지 않고 이 브라우저의 마지막 테마로 먼저 그린다(첫 그림 깜빡임 방지).
applyTheme(readThemeHint() ?? 'auto')
// 모바일 셸을 쓸지도 그리기 전에 정한다(데스크톱 셸이 잠깐 보였다가 바뀌지 않게).
initMobileShell()
initBackHistory()

// 고른 언어의 카탈로그를 받은 뒤 그린다. 받지 못해도 영어로 그린다(i18nReady는 실패하지 않는다).
void i18nReady.then(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
})
