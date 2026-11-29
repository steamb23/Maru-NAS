// 서버 백그라운드 작업(시스템 업데이트, 컨테이너 관리자의 compose 명령)의 출력 버퍼와 걸린 시간. DOM에 의존하지 않아
// node 환경에서 테스트한다.
import type { Job, JobOutput } from '../../api/types.gen'
import { formatUnit } from './format'

// 브라우저에 두는 출력의 상한(글자). 넘으면 앞을 줄 경계에서 버린다(오류는 끝에 있다).
export const OUTPUT_LIMIT = 512 * 1024
const OUTPUT_KEEP = 384 * 1024

// OutputBuffer는 작업 하나의 받은 출력이다. next는 다음 요청의 위치(서버의 논리 위치)다.
export interface OutputBuffer {
  jobId: string
  text: string
  next: number
  // 줄 수(화면 표시용). 앞을 버려도 받은 전체 줄 수를 센다.
  lines: number
  // 앞부분이 없다(서버가 상한으로 버렸거나 이 창이 버렸다).
  truncated: boolean
}

export function emptyOutput(jobId: string): OutputBuffer {
  return { jobId, text: '', next: 0, lines: 0, truncated: false }
}

function countLines(s: string): number {
  let n = 0
  for (let i = s.indexOf('\n'); i >= 0; i = s.indexOf('\n', i + 1)) n++
  return n
}

// appendOutput은 받은 조각을 붙인다. 요청한 위치보다 뒤에서 시작하면(서버가 앞을 버림) 앞이 없다고 표시한다.
export function appendOutput(buf: OutputBuffer, out: JobOutput): OutputBuffer {
  let text = buf.text + out.text
  let truncated = buf.truncated || out.from > buf.next
  if (text.length > OUTPUT_LIMIT) {
    let cut = text.length - OUTPUT_KEEP
    const nl = text.indexOf('\n', cut)
    if (nl >= 0) cut = nl + 1
    text = text.slice(cut)
    truncated = true
  }
  return { jobId: buf.jobId, text, next: out.next, lines: buf.lines + countLines(out.text), truncated }
}

// elapsedSeconds는 작업이 걸린(진행 중이면 지금까지의) 초다.
export function elapsedSeconds(job: Job, now: number): number {
  const start = Date.parse(job.startedAt)
  const end = job.endedAt ? Date.parse(job.endedAt) : now
  if (Number.isNaN(start) || Number.isNaN(end)) return 0
  return Math.max(0, Math.round((end - start) / 1000))
}

// formatElapsed는 걸린 시간을 ko "4분 12초", en "4m 12s"처럼 쓴다(한 시간이 넘으면 시와 분).
export function formatElapsed(seconds: number, locale: string): string {
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = seconds % 60
  const parts: string[] = []
  if (h > 0) parts.push(formatUnit(h, 'hour', locale, 'narrow'))
  if (h > 0 || m > 0) parts.push(formatUnit(m, 'minute', locale, 'narrow'))
  if (h === 0) parts.push(formatUnit(s, 'second', locale, 'narrow'))
  return parts.join(' ')
}
