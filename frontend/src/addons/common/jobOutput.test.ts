import { describe, expect, it } from 'vitest'
import type { Job, JobOutput } from '../../api/types.gen'
import { OUTPUT_LIMIT, appendOutput, elapsedSeconds, emptyOutput } from './jobOutput'

const job = (over: Partial<Job> = {}): Job => ({
  id: '20261024-101500-1a2b3c4d',
  kind: 'apt-upgrade',
  state: 'running',
  owner: 'admin',
  mine: true,
  startedAt: '2026-10-24T10:15:00Z',
  outputEnd: 0,
  ...over,
})

const out = (from: number, text: string, over: Partial<JobOutput> = {}): JobOutput => ({
  from,
  next: from + text.length,
  text,
  more: false,
  state: 'running',
  ...over,
})

describe('작업 출력', () => {
  it('appendOutput은 커서를 따라 붙이고 서버가 앞을 버린 틈을 표시한다', () => {
    let buf = emptyOutput('j')
    buf = appendOutput(buf, out(0, 'a\nb\n'))
    buf = appendOutput(buf, out(4, 'c'))
    expect(buf).toMatchObject({ text: 'a\nb\nc', next: 5, lines: 2, truncated: false })
    buf = appendOutput(buf, out(100, 'd\n'))
    expect(buf).toMatchObject({ text: 'a\nb\ncd\n', next: 102, truncated: true })
  })

  it('appendOutput은 상한을 넘으면 앞을 줄 경계에서 버린다', () => {
    const line = 'x'.repeat(99) + '\n'
    let buf = emptyOutput('j')
    let from = 0
    for (let i = 0; i < 7; i++) {
      const text = line.repeat(1000)
      buf = appendOutput(buf, out(from, text))
      from += text.length
    }
    expect(buf.text.length).toBeLessThanOrEqual(OUTPUT_LIMIT)
    expect(buf.text.startsWith('x')).toBe(true)
    expect(buf.truncated).toBe(true)
    expect(buf.lines).toBe(7000)
    expect(buf.next).toBe(from)
  })

  it('elapsedSeconds는 끝났으면 끝난 시각까지 잰다', () => {
    const now = Date.parse('2026-10-24T10:19:12Z')
    expect(elapsedSeconds(job(), now)).toBe(252)
    expect(elapsedSeconds(job({ endedAt: '2026-10-24T10:16:00Z' }), now)).toBe(60)
    expect(elapsedSeconds(job({ startedAt: 'bad' }), now)).toBe(0)
  })
})
