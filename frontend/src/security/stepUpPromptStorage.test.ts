import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isStepUpPromptDismissed, parseDismissed, setStepUpPromptDismissed } from './stepUpPromptStorage'

describe('parseDismissed', () => {
  it('형식이 틀린 값은 버린다', () => {
    expect(parseDismissed(null)).toEqual([])
    expect(parseDismissed('{')).toEqual([])
    expect(parseDismissed('{"a":1}')).toEqual([])
    expect(parseDismissed('["alice",1,"",null,"bob"]')).toEqual(['alice', 'bob'])
  })
})

describe('setStepUpPromptDismissed', () => {
  let data: Map<string, string>
  beforeEach(() => {
    data = new Map()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
    })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('사용자마다 기억하고 되돌린다', () => {
    expect(setStepUpPromptDismissed('alice', true)).toBe(true)
    expect(isStepUpPromptDismissed('alice')).toBe(true)
    expect(isStepUpPromptDismissed('bob')).toBe(false)
    setStepUpPromptDismissed('alice', false)
    expect(isStepUpPromptDismissed('alice')).toBe(false)
    expect(data.size).toBe(0)
  })

  it('저장소를 쓸 수 없으면 false를 돌려주고 예외를 던지지 않는다', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('denied')
      },
      setItem: () => {
        throw new Error('denied')
      },
    })
    expect(isStepUpPromptDismissed('alice')).toBe(false)
    expect(setStepUpPromptDismissed('alice', true)).toBe(false)
  })
})
