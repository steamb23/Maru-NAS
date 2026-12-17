import { describe, expect, it } from 'vitest'
import { type ColumnSize, canResize, changedWidths, fitColumns, resizeColumns, visibleColumns, withoutWidths } from './tableLayout'

const cols: ColumnSize[] = [
  { id: 'check', width: 40, fixed: true },
  { id: 'name', flex: true, min: 120 },
  { id: 'state', width: 100, min: 60 },
  { id: 'ports', width: 140, min: 60, hideBelow: 500 },
  { id: 'actions', width: 60, fixed: true },
]
const sum = (w: readonly number[]) => w.reduce((a, b) => a + b, 0)

describe('visibleColumns', () => {
  it('hides columns only when the area is measured and too narrow', () => {
    expect(visibleColumns(cols, 0)).toHaveLength(5)
    expect(visibleColumns(cols, 500)).toHaveLength(5)
    expect(visibleColumns(cols, 499).map((c) => c.id)).toEqual(['check', 'name', 'state', 'actions'])
  })
})

describe('fitColumns', () => {
  it('gives the rest to the flex column', () => {
    expect(fitColumns(cols, {}, 800)).toEqual([40, 460, 100, 140, 60])
    expect(fitColumns(cols, { state: 200 }, 800)).toEqual([40, 360, 200, 140, 60])
  })

  it('clamps stored widths to the current minimum', () => {
    expect(fitColumns(cols, { state: 10, check: 300 }, 800)[2]).toBe(60)
    expect(fitColumns(cols, { state: 10, check: 300 }, 800)[0]).toBe(40)
  })

  it('shrinks resizable columns when they do not fit, then overflows', () => {
    const w = fitColumns(cols, { state: 300, ports: 300 }, 500)
    expect(sum(w)).toBeLessThanOrEqual(500)
    expect(w[1]).toBe(120)
    expect(w[2]).toBe(w[3])
    expect(fitColumns(cols, {}, 200)).toEqual([40, 120, 60, 60, 60])
  })
})

describe('canResize', () => {
  it('needs a resizable column on both sides of the boundary', () => {
    expect(cols.map((_, i) => canResize(cols, i))).toEqual([false, true, true, false, false])
  })
})

describe('resizeColumns', () => {
  const w = [40, 460, 100, 140, 60]

  it('moves the boundary and keeps the total', () => {
    expect(resizeColumns(cols, w, 2, 30)).toEqual([40, 460, 130, 110, 60])
    expect(resizeColumns(cols, w, 2, -30)).toEqual([40, 460, 70, 170, 60])
    expect(resizeColumns(cols, w, 1, 30)).toEqual([40, 490, 70, 140, 60])
  })

  it('takes from the next column once the nearest one reaches its minimum', () => {
    expect(resizeColumns(cols, w, 1, 100)).toEqual([40, 560, 60, 80, 60])
    expect(resizeColumns(cols, w, 1, 9999)).toEqual([40, 580, 60, 60, 60])
    expect(resizeColumns(cols, w, 2, -9999)).toEqual([40, 120, 60, 520, 60])
  })
})

describe('changedWidths', () => {
  it('stores only the columns that changed', () => {
    const before = fitColumns(cols, {}, 800)
    expect(changedWidths(cols, {}, before, resizeColumns(cols, before, 1, 30))).toEqual({ state: 70 })
    const same = {}
    expect(changedWidths(cols, same, before, before)).toBe(same)
  })

  it('keeps the layout where it was dropped, even when columns were squeezed', () => {
    const stored = { state: 300, ports: 300 }
    const before = fitColumns(cols, stored, 500)
    const after = resizeColumns(cols, before, 2, 20)
    expect(fitColumns(cols, changedWidths(cols, stored, before, after), 500).slice(2)).toEqual(after.slice(2))
  })

  it('keeps stored widths of hidden columns', () => {
    const narrow = visibleColumns(cols, 400)
    const before = fitColumns(narrow, { ports: 222 }, 400)
    expect(changedWidths(narrow, { ports: 222 }, before, resizeColumns(narrow, before, 1, 10))).toEqual({ ports: 222, state: 90 })
  })
})

describe('withoutWidths', () => {
  it('resets both sides of the boundary', () => {
    expect(withoutWidths(cols, { state: 1, ports: 2 }, 1)).toEqual({ ports: 2 })
    expect(withoutWidths(cols, { state: 1, ports: 2 }, 2)).toEqual({})
  })
})
