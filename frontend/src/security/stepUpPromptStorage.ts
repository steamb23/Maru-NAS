// 로그인 직후 단계(2차 인증, 패스키로 로그인 켜기 권유)를 다시 보지 않기로 한 사용자 이름을 localStorage
// (maru.stepUpPrompt)에 읽고 쓴다. 기기마다 쓸 수 있는 수단이 다르므로 브라우저마다 따로 둔다. 권유만 없애고 기능을
// 막는 정책은 그대로다(그 기능을 열 때 확인한다). 되돌리기는 설정의 보안 페이지에 있다.
//
// 저장소에 접근할 수 없으면(사생활 보호 모드 등) 빈 값으로 동작하고, 저장하지 못했으면 false를 돌려준다.
import { addDismissed, removeDismissed } from './passkeyLogin'

const STORAGE_KEY = 'maru.stepUpPrompt'

// parseDismissed는 저장한 문자열(사용자 이름 배열)을 읽는다. 형식이 틀리면 빈 값이다.
export function parseDismissed(raw: string | null): string[] {
  if (raw === null) return []
  try {
    const v: unknown = JSON.parse(raw)
    return Array.isArray(v) ? v.filter((u): u is string => typeof u === 'string' && u !== '') : []
  } catch {
    return []
  }
}

function load(): string[] {
  try {
    return parseDismissed(localStorage.getItem(STORAGE_KEY))
  } catch {
    return []
  }
}

export function isStepUpPromptDismissed(username: string): boolean {
  return load().includes(username)
}

// setStepUpPromptDismissed는 그 사용자에게 로그인 직후 단계를 다시 보이지 않게(true) 하거나 다시 보이게(false) 한다.
export function setStepUpPromptDismissed(username: string, dismissed: boolean): boolean {
  const next = dismissed ? addDismissed(load(), username) : removeDismissed(load(), username)
  try {
    if (next.length === 0) localStorage.removeItem(STORAGE_KEY)
    else localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    return true
  } catch {
    return false
  }
}
