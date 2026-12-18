// 연결 프로그램 저장소: 사용자가 확장자마다 정한 연결(설정의 연결 앱). DOM에 의존하지 않아 node 환경에서 테스트한다.
//
// 백엔드에 사용자별로 저장한다(/api/preferences의 openWith, PUT /api/preferences/open-with로 목록 전체). 탐색기 창과
// 설정의 연결 앱 페이지가 열 때 load()로 가져오고, 바꾸면 열린 모든 탐색기 창에 바로 적용한다(창이 구독한다).
// 저장은 다른 설정 저장소와 같은 저장 큐(api/saveQueue.ts)를 쓴다.
import { create } from 'zustand'
import * as client from '../api/client'
import { createSaveQueue } from '../api/saveQueue'
import { MaxOpenWithRules, type OpenWithRule, type Preferences } from '../api/types.gen'
import type { PreviewKind } from './kinds'
import { validExt, withRule } from './openWith'

// idle: 아직 불러오지 않음. loading: 불러오는 중. ready: 설정 있음. error: 불러오지 못함(기본 보기로 열고 저장하지 않는다).
export type OpenWithStatus = 'idle' | 'loading' | 'ready' | 'error'

export interface OpenWithData {
  status: OpenWithStatus
  rules: readonly OpenWithRule[]
  // saveFailed는 마지막 저장이 실패했는지다(설정 화면이 알린다). 다음 저장이 성공하면 지운다.
  saveFailed: boolean
}

export interface OpenWithActions {
  // load는 user의 연결을 받는다. 지난번과 다른 사용자면 받기 전에 비운다.
  load: (user: string) => Promise<void>
  // set은 ext의 연결을 kind로 바꾸고(null이면 지우고) 저장한다. 불러오기 전에는 무시한다(저장된 값을 덮어쓰지 않게).
  // 저장할 수 없는 열쇠(validExt)와 상한을 넘는 새 연결은 더하지 않고 false다.
  set: (ext: string, kind: PreviewKind | null) => boolean
  clear: () => void
}

export type OpenWithStore = OpenWithData & OpenWithActions

export interface OpenWithApi {
  fetchPreferences: () => Promise<Preferences>
  saveOpenWith: (rules: readonly OpenWithRule[]) => Promise<void>
}

export const initialOpenWith: OpenWithData = { status: 'idle', rules: [], saveFailed: false }

export function createOpenWithStore(api: OpenWithApi) {
  return create<OpenWithStore>()((set, get) => {
    // load·clear마다 바뀐다. 늦게 도착한 응답을 버리는 데 쓴다.
    let generation = 0
    let owner: string | null = null
    const saves = createSaveQueue(api.saveOpenWith, (ok) => set({ saveFailed: !ok }))

    return {
      ...initialOpenWith,

      load: async (user) => {
        const gen = ++generation
        if (owner !== user) {
          owner = user
          saves.reset()
          set(initialOpenWith)
        }
        // 열 때마다 다시 받는다(다른 탭에서 바꾼 값).
        set({ status: 'loading' })
        try {
          const prefs = await api.fetchPreferences()
          if (gen !== generation) return
          set({ status: 'ready', rules: prefs.openWith?.rules ?? [] })
        } catch {
          if (gen === generation) set({ status: 'error' })
        }
      },

      set: (ext, kind) => {
        const s = get()
        if (s.status !== 'ready' || !validExt(ext)) return false
        const rules = withRule(s.rules, ext, kind)
        if (rules.length > MaxOpenWithRules) return false
        set({ rules })
        saves.push(rules)
        return true
      },

      clear: () => {
        generation++
        owner = null
        saves.reset()
        set(initialOpenWith)
      },
    }
  })
}

export const useOpenWithStore = createOpenWithStore({
  fetchPreferences: () => client.fetchPreferences(),
  saveOpenWith: (rules) => client.saveOpenWith(rules),
})
