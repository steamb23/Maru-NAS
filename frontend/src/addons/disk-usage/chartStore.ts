// 폴더 보기의 시각화(끄기, 트리맵, 원형) 설정. 사용자별로 백엔드에 저장한다(/api/preferences의 diskUsage). 창은 열 때
// load()로 가져온다. DOM에 의존하지 않아 node 환경에서 테스트한다.
import { create } from 'zustand'
import { fetchPreferences } from '../../api/client'
import { saveDiskUsagePrefs } from '../../api/diskUsage'
import { createSaveQueue } from '../../api/saveQueue'
import type { DiskUsagePrefs, Preferences } from '../../api/types.gen'

export type Chart = DiskUsagePrefs['chart']

// CHARTS는 화면에 보이는 순서다.
export const CHARTS: readonly Chart[] = ['off', 'treemap', 'ring']

// toChart는 저장된 값이다. 없거나 모르는 값이면 트리맵이다.
export const toChart = (v: string | undefined): Chart => CHARTS.find((c) => c === v) ?? 'treemap'

export interface ChartStore {
  // chart는 불러오기 전에는 null이다(다른 모양이 잠깐 보였다 바뀌지 않게).
  chart: Chart | null
  load: () => Promise<void>
  set: (chart: Chart) => void
}

export interface ChartApi {
  fetchPreferences: () => Promise<Pick<Preferences, 'diskUsage'>>
  save: (prefs: DiskUsagePrefs) => Promise<void>
}

export function createChartStore(api: ChartApi) {
  return create<ChartStore>()((set, get) => {
    // load·set마다 바뀐다. 불러오는 동안 고른 값을 늦게 온 응답이 되돌리지 않게 한다.
    let generation = 0
    // 실패는 다음 변경 때 다시 보낸다. 다시 고르면 되므로 따로 알리지 않는다.
    const saves = createSaveQueue(api.save, () => {})
    return {
      chart: null,
      load: async () => {
        const gen = ++generation
        let next: Chart = get().chart ?? 'treemap'
        try {
          next = toChart((await api.fetchPreferences()).diskUsage?.chart)
        } catch {
          // 받지 못하면 지금 값(처음이면 트리맵)으로 그린다.
        }
        if (gen === generation) set({ chart: next })
      },
      set: (chart) => {
        generation++
        if (get().chart === chart) return
        set({ chart })
        saves.push({ chart })
      },
    }
  })
}

export const useChartStore = createChartStore({ fetchPreferences, save: saveDiskUsagePrefs })
