import { describe, expect, it, vi } from 'vitest'
import { createTableWidthsStore } from './tableWidthsStore'

const tick = () => new Promise((r) => setTimeout(r))

describe('tableWidthsStore', () => {
  it('loads saved widths and saves every table at once', async () => {
    const save = vi.fn().mockResolvedValue(undefined)
    const store = createTableWidthsStore({ fetchPreferences: async () => ({ tableColumns: { a: { x: 100 } } }), save })
    await store.getState().load()
    store.getState().set('b', { y: 80 })
    expect(store.getState().tables).toEqual({ a: { x: 100 }, b: { y: 80 } })
    await tick()
    expect(save).toHaveBeenLastCalledWith({ a: { x: 100 }, b: { y: 80 } })
    store.getState().set('a', {})
    await tick()
    expect(save).toHaveBeenLastCalledWith({ b: { y: 80 } })
  })

  it('does not overwrite saved widths it could not read', async () => {
    const save = vi.fn().mockResolvedValue(undefined)
    const store = createTableWidthsStore({ fetchPreferences: () => Promise.reject(new Error('offline')), save })
    await store.getState().load()
    store.getState().set('a', { x: 90 })
    expect(store.getState()).toMatchObject({ status: 'error', tables: { a: { x: 90 } } })
    await tick()
    expect(save).not.toHaveBeenCalled()
  })

  it('ignores a response that arrives after clear', async () => {
    let done: (v: { tableColumns: Record<string, Record<string, number>> }) => void = () => {}
    const store = createTableWidthsStore({ fetchPreferences: () => new Promise((r) => (done = r)), save: vi.fn() })
    const loading = store.getState().load()
    store.getState().clear()
    done({ tableColumns: { a: { x: 100 } } })
    await loading
    expect(store.getState()).toMatchObject({ status: 'idle', tables: {} })
  })
})
