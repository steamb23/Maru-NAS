import { describe, expect, it } from 'vitest'
import { type BackLayer, addLayer, depthOf, desiredDepth, historyStep, layersToClose, removeLayer } from './backStack'

const layer = (id: number, base = false, closing = false): BackLayer => ({ id, base, closing })

describe('addLayer and removeLayer', () => {
  it('keeps the visible window below the layers opened over it', () => {
    let layers = addLayer([], layer(1)) // "모든 앱"
    layers = addLayer(layers, layer(2, true)) // 창이 보인다
    layers = addLayer(layers, layer(3)) // 개요
    expect(layers.map((l) => l.id)).toEqual([2, 1, 3])
    expect(removeLayer(layers, 1).map((l) => l.id)).toEqual([2, 3])
  })
})

describe('desiredDepth', () => {
  it('counts the open layers that are not closing, only in the mobile shell', () => {
    const layers = [layer(1, true), layer(2), layer(3, false, true)]
    expect(desiredDepth(layers, true)).toBe(2)
    expect(desiredDepth(layers, false)).toBe(0)
  })
})

describe('historyStep', () => {
  it('pushes entries for new layers and goes back for closed ones', () => {
    expect(historyStep(1, 3)).toEqual({ push: 2, back: 0 })
    expect(historyStep(3, 1)).toEqual({ push: 0, back: 2 })
    expect(historyStep(2, 2)).toEqual({ push: 0, back: 0 })
  })
})

describe('layersToClose', () => {
  it('closes from the top and skips layers already closing', () => {
    const layers = [layer(1, true), layer(2), layer(3, false, true), layer(4)]
    expect(layersToClose(layers, 1).map((l) => l.id)).toEqual([4])
    expect(layersToClose(layers, 2).map((l) => l.id)).toEqual([4, 2])
    expect(layersToClose(layers, 9).map((l) => l.id)).toEqual([4, 2, 1])
    expect(layersToClose(layers, 0)).toEqual([])
  })
})

describe('depthOf', () => {
  it('reads our depth and treats other states as the page entry', () => {
    expect(depthOf({ maruBack: 2 })).toBe(2)
    expect(depthOf(null)).toBe(0)
    expect(depthOf({ other: 1 })).toBe(0)
    expect(depthOf({ maruBack: -1 })).toBe(0)
    expect(depthOf({ maruBack: '2' })).toBe(0)
  })
})
