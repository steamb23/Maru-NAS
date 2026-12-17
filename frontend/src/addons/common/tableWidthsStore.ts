// 표의 열 너비 저장소. 사용자별로 백엔드에 저장한다(/api/preferences의 tableColumns). 로그인하면 Desktop이 load()로
// 가져오고 로그아웃하면 clear()로 비운다. DOM에 의존하지 않아 node 환경에서 테스트한다.
import { create } from 'zustand'
import * as client from '../../api/client'
import { createSaveQueue } from '../../api/saveQueue'
import type { Preferences } from '../../api/types.gen'
import type { ColumnWidths } from './tableLayout'

export type TableWidths = Readonly<Record<string, ColumnWidths>>

export interface TableWidthsStore {
  // error면 이 탭에서만 바뀐다(저장된 값을 모르고 덮어쓰지 않게). 다음에 표를 열 때 다시 가져온다.
  status: 'idle' | 'loading' | 'ready' | 'error'
  tables: TableWidths
  load: () => Promise<void>
  // set은 표 하나의 너비를 바꾼다. 비어 있으면 그 표를 기본 너비로 되돌린다.
  set: (table: string, widths: ColumnWidths) => void
  clear: () => void
}

export interface TableWidthsApi {
  fetchPreferences: () => Promise<Pick<Preferences, 'tableColumns'>>
  save: (tables: TableWidths) => Promise<void>
}

export function createTableWidthsStore(api: TableWidthsApi) {
  return create<TableWidthsStore>()((set, get) => {
    // load·clear마다 바뀐다. 로그아웃한 뒤 늦게 도착한 응답을 버리는 데 쓴다.
    let generation = 0
    // 실패하면 이 탭의 값은 그대로 두고 다음 변경 때 다시 보낸다.
    const saves = createSaveQueue(api.save, () => {})
    return {
      status: 'idle',
      tables: {},
      load: async () => {
        const gen = ++generation
        saves.reset()
        set({ status: 'loading' })
        try {
          const { tableColumns } = await api.fetchPreferences()
          if (gen === generation) set({ status: 'ready', tables: tableColumns ?? {} })
        } catch {
          if (gen === generation) set({ status: 'error' })
        }
      },
      set: (table, widths) => {
        const { [table]: _, ...rest } = get().tables
        const tables = Object.keys(widths).length > 0 ? { ...rest, [table]: widths } : rest
        set({ tables })
        if (get().status === 'ready') saves.push(tables)
      },
      clear: () => {
        generation++
        saves.reset()
        set({ status: 'idle', tables: {} })
      },
    }
  })
}

export const useTableWidthsStore = createTableWidthsStore({
  fetchPreferences: () => client.fetchPreferences(),
  save: (t) => client.saveTableColumns(t),
})
