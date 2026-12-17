// 로그인 상태 저장소. DOM에 의존하지 않아 node 환경에서 테스트한다.
//
// 로그인 상태는 localStorage·sessionStorage에 저장하지 않는다. 앱을 시작할 때마다
// restore()로 백엔드에 세션 유효 여부를 묻고, 세션 쿠키(HttpOnly)가 살아 있으면 복원한다.
// 그래서 새로고침이나 새 탭에서도 다시 로그인하지 않는다.
import { create } from 'zustand'
import * as client from '../api/client'
import type { ChallengeInfo, LoginResponse, PasskeyLoginOffer, SessionInfo, StepUpInfo } from '../api/types.gen'
import { isPasskeyLoginOfferDismissed, passkeyLoginFor } from '../security/passkeyLoginStorage'
import { isStepUpPromptDismissed } from '../security/stepUpPromptStorage'
import { passkeysSupported } from '../security/webauthn'
import { leaveScreen } from '../shell/screenTransition'
import { initialWindowData, useWindowStore } from '../windows/store'

// checking: 세션 확인 중. offline: 백엔드에 연결할 수 없음.
// loggedOut: 로그인 화면. challenge: 2차 인증 입력 중. loggedIn: 데스크톱.
// stepUp: 로그인을 마쳤고(세션 있음) 보안 강화 모드의 2차 인증이나 패스키로 로그인 켜기를 권하는 중.
// 건너뛰면 데스크톱으로 간다.
export type AuthStatus = 'checking' | 'offline' | 'loggedOut' | 'challenge' | 'stepUp' | 'loggedIn'

// ScreenChange는 로그인 화면과 데스크톱 사이를 오가는 방향이다.
// signIn: 로그인 화면 → 데스크톱. signOut: 데스크톱 → 로그인 화면(로그아웃, 세션 만료).
export type ScreenChange = 'signIn' | 'signOut'

// 로그인 화면에 보여 줄 안내. expired: 세션이 만료되어 로그인 화면으로 돌아옴.
export type AuthNotice = 'expired' | null

export interface AuthData {
  status: AuthStatus
  user: SessionInfo | null
  challenge: ChallengeInfo | null
  // stepUp은 로그인 직후 권하는 2차 인증이다(status가 stepUp일 때).
  stepUp: StepUpInfo | null
  // passkeyOffer는 로그인 직후 권하는 패스키로 로그인 켜기다(status가 stepUp일 때). stepUp과 함께 올 수 있다.
  passkeyOffer: PasskeyLoginOffer | null
  notice: AuthNotice
  // 창 배치의 주인. 다른 사용자가 로그인하면 창을 모두 닫는다.
  windowsOwner: string | null
  // OMV 세션의 예상 만료 시각(이 브라우저의 Date.now() 기준 ms). 모르거나 자동 로그아웃이 꺼져 있으면 null.
  expiresAt: number | null
}

export interface AuthActions {
  // restore는 백엔드에 세션을 물어 상태를 정한다.
  restore: () => Promise<void>
  // login·verify는 실패하면 ApiError 등을 그대로 던진다. 문구는 화면이 정한다(messages.ts).
  login: (username: string, password: string) => Promise<void>
  verify: (response: string) => Promise<void>
  // completePasskeyLogin은 패스키로 풀어 낸 비밀번호로 로그인을 마친다(일반 로그인과 같은 응답을 받는다). rotated는
  // 브라우저 항목을 다음 키 조각용으로 바꿔 저장했는지다(unlockPasskeyLogin의 결과).
  completePasskeyLogin: (password: string, rotated: boolean) => Promise<void>
  // cancelChallenge는 2차 인증을 그만두고 로그인 화면으로 돌아간다.
  cancelChallenge: () => void
  // finishStepUp은 로그인 직후의 2차 인증·패스키로 로그인 켜기를 마치거나(assurance: 새 보증 수준) 건너뛰고(인자 없음)
  // 데스크톱으로 간다.
  finishStepUp: (assurance?: SessionInfo['assurance']) => Promise<void>
  logout: () => Promise<void>
  // expire는 세션이 만료됐을 때(다른 요청이 401을 받음) 로그인 화면으로 보낸다. 창 배치는 남긴다.
  expire: () => void
  // sessionUpdated는 활동 신호·세션 확인 응답으로 받은 새 세션 정보(만료 시간)를 반영한다.
  sessionUpdated: (info: SessionInfo) => void
}

export type AuthStore = AuthData & AuthActions

// AuthApi는 저장소가 쓰는 API 호출이다. 테스트에서 바꿔 끼운다.
export interface AuthApi {
  fetchSession: () => Promise<SessionInfo>
  login: (username: string, password: string) => Promise<LoginResponse>
  verifyChallenge: (response: string) => Promise<LoginResponse>
  finishPasskeyLogin: (password: string, rotated: boolean) => Promise<LoginResponse>
  logout: () => Promise<void>
}

export interface AuthDeps {
  api: AuthApi
  // resetWindows는 창을 모두 닫는다.
  resetWindows: () => void
  // now는 현재 시각(ms)이다. 기본값은 Date.now.
  now?: () => number
  // beforeScreenChange는 화면을 바꾸기 직전에 불리며, 이 Promise가 끝난 뒤 상태를 바꾼다(나가는 화면의 애니메이션).
  // 실패해도 화면은 바꾼다. 없으면 바로 바꾼다. 세션 복원(restore)에서는 부르지 않는다.
  beforeScreenChange?: (change: ScreenChange) => Promise<void>
  // shouldOfferPasskeyLogin은 서버가 권한 패스키로 로그인 켜기를 이 브라우저에서 권할지다(이 브라우저에 등록이
  // 없고, 패스키를 쓸 수 있고, "다시 묻지 않기"를 고르지 않음). 없으면 권하지 않는다.
  shouldOfferPasskeyLogin?: (username: string) => boolean
  // isStepUpDismissed는 이 사용자가 이 브라우저에서 로그인 직후 단계를 다시 보지 않기로 했는지다. 그러면 2차 인증도
  // 패스키로 로그인 켜기도 권하지 않고 바로 데스크톱으로 간다. 없으면 늘 권한다.
  isStepUpDismissed?: (username: string) => boolean
}

export const initialAuthData: AuthData = {
  status: 'checking',
  user: null,
  challenge: null,
  stepUp: null,
  passkeyOffer: null,
  notice: null,
  windowsOwner: null,
  expiresAt: null,
}

export function createAuthStore({
  api,
  resetWindows,
  now = Date.now,
  beforeScreenChange,
  shouldOfferPasskeyLogin = () => false,
  isStepUpDismissed = () => false,
}: AuthDeps) {
  return create<AuthStore>()((set, get) => {
    const leave = (change: ScreenChange) =>
      beforeScreenChange ? beforeScreenChange(change).catch(() => {}) : Promise.resolve()
    // 로그아웃·세션 만료로 데스크톱을 떠나는 중이면 true. 그동안 상태는 loggedIn으로 두고,
    // 그사이 다른 요청이 받은 401(expire)이나 로그아웃이 같은 전환을 다시 시작하지 않게 한다.
    let signingOut = false

    const expiresAt = (info: SessionInfo) =>
      info.expiresInSeconds === undefined ? null : now() + info.expiresInSeconds * 1000

    const signedIn = (user: SessionInfo) => {
      const owner = get().windowsOwner
      if (owner !== null && owner !== user.username) resetWindows()
      set({
        status: 'loggedIn',
        user,
        challenge: null,
        stepUp: null,
        passkeyOffer: null,
        notice: null,
        windowsOwner: user.username,
        expiresAt: expiresAt(user),
      })
    }

    const handleLogin = async (res: LoginResponse) => {
      if (res.status === 'authenticated' && res.session) {
        const session = res.session
        const stepUp = res.stepUp && res.stepUp.methods.length > 0 ? res.stepUp : null
        const offer = res.passkeyLoginOffer && shouldOfferPasskeyLogin(session.username) ? res.passkeyLoginOffer : null
        if ((stepUp || offer) && !isStepUpDismissed(session.username)) {
          // 세션은 이미 만들어졌다. 로그인 화면에 머물며 2차 인증·패스키로 로그인 켜기를 권한다(새로 고침하면 건너뛴
          // 것과 같다).
          set({ status: 'stepUp', user: session, stepUp, passkeyOffer: offer, challenge: null, notice: null })
          return
        }
        await leave('signIn')
        signedIn(session)
      } else if (res.status === 'challengeRequired' && res.challenge)
        set({ status: 'challenge', challenge: res.challenge, notice: null })
    }

    return {
      ...initialAuthData,

      restore: async () => {
        // 연결 끊김 화면에서 다시 시도할 때는 화면을 바꾸지 않는다(깜빡이지 않게).
        if (get().status !== 'offline') set({ status: 'checking' })
        try {
          signedIn(await api.fetchSession())
        } catch (err) {
          if (err instanceof client.ApiError && err.status === 401) set({ status: 'loggedOut', user: null })
          else set({ status: 'offline' })
        }
      },

      login: async (username, password) => {
        await handleLogin(await api.login(username, password))
      },

      completePasskeyLogin: async (password, rotated) => {
        await handleLogin(await api.finishPasskeyLogin(password, rotated))
      },

      verify: async (response) => {
        try {
          await handleLogin(await api.verifyChallenge(response))
        } catch (err) {
          // 대기 중 로그인이 만료됐으면 처음부터 다시 로그인해야 한다.
          if (err instanceof client.ApiError && err.code === 'challenge_expired') {
            set({ status: 'loggedOut', challenge: null })
          }
          throw err
        }
      },

      cancelChallenge: () => {
        if (get().status === 'challenge') set({ status: 'loggedOut', challenge: null })
      },

      finishStepUp: async (assurance) => {
        const { status, user } = get()
        if (status !== 'stepUp' || !user) return
        await leave('signIn')
        signedIn(assurance ? { ...user, assurance } : user)
      },

      logout: async () => {
        if (signingOut) return
        signingOut = true
        // 나가는 애니메이션과 로그아웃 요청을 함께 진행한다. 로그아웃 뒤 다른 요청이 받는 401은 signingOut으로 무시된다.
        await Promise.all([
          api.logout().catch(() => {
            // 백엔드에 닿지 않아도 화면은 로그인 화면으로 보낸다. 세션은 백엔드에서 만료된다.
          }),
          leave('signOut'),
        ])
        signingOut = false
        resetWindows()
        set({
          status: 'loggedOut',
          user: null,
          challenge: null,
          stepUp: null,
          passkeyOffer: null,
          notice: null,
          windowsOwner: null,
          expiresAt: null,
        })
      },

      expire: () => {
        // 로그인 직후 2차 인증·패스키로 로그인을 권하는 동안 세션이 끝났으면(오래 기다림) 애니메이션 없이 로그인
        // 화면으로 돌린다.
        if (get().status === 'stepUp') {
          set({ status: 'loggedOut', user: null, stepUp: null, passkeyOffer: null, notice: 'expired', expiresAt: null })
          return
        }
        if (get().status !== 'loggedIn' || signingOut) return
        const expired = () => set({ status: 'loggedOut', user: null, notice: 'expired', expiresAt: null })
        if (!beforeScreenChange) return expired()
        signingOut = true
        void leave('signOut').then(() => {
          signingOut = false
          expired()
        })
      },

      sessionUpdated: (info) => {
        const user = get().user
        if (get().status !== 'loggedIn' || user?.username !== info.username) return
        set({ user: info, expiresAt: expiresAt(info) })
      },
    }
  })
}

export const useAuthStore = createAuthStore({
  api: client,
  resetWindows: () => useWindowStore.setState(initialWindowData),
  beforeScreenChange: leaveScreen,
  shouldOfferPasskeyLogin: (u) => passkeysSupported() && !passkeyLoginFor(u) && !isPasskeyLoginOfferDismissed(u),
  isStepUpDismissed: isStepUpPromptDismissed,
})
