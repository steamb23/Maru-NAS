import { describe, expect, it, vi } from 'vitest'
import { createChartStore, toChart } from './chartStore'

describe('chartStore', () => {
  it('없거나 모르는 값은 트리맵이다', () => {
    expect(toChart(undefined)).toBe('treemap')
    expect(toChart('pie')).toBe('treemap')
    expect(toChart('off')).toBe('off')
  })

  it('저장한 값을 불러오고, 바꾸면 저장한다', async () => {
    const save = vi.fn(async () => {})
    const store = createChartStore({ fetchPreferences: async () => ({ diskUsage: { chart: 'ring' } }), save })
    await store.getState().load()
    expect(store.getState().chart).toBe('ring')
    store.getState().set('off')
    store.getState().set('off')
    expect(store.getState().chart).toBe('off')
    await vi.waitFor(() => expect(save).toHaveBeenCalledExactlyOnceWith({ chart: 'off' }))
  })

  it('불러오는 동안 고른 값을 늦은 응답이 되돌리지 않는다', async () => {
    let answer: (v: object) => void = () => {}
    const store = createChartStore({ fetchPreferences: () => new Promise((r) => (answer = r)), save: async () => {} })
    const loading = store.getState().load()
    store.getState().set('off')
    answer({ diskUsage: { chart: 'ring' } })
    await loading
    expect(store.getState().chart).toBe('off')
  })
})
