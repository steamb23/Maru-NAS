import { describe, expect, it } from 'vitest'
import type { ComposeProject, Job, JobsResponse } from '../../api/types.gen'
import {
  commandEnabled,
  composeJobs,
  dirtyDraft,
  dirtyTabs,
  failedSteps,
  lineKind,
  logPieces,
  maskSecrets,
  matchProject,
  nameTaken,
  pickComposeJob,
  portLabel,
  portURL,
  rejectMark,
  servicesSummary,
  splitLogPrefix,
  stateBadges,
  stepSeconds,
  validDescription,
  validName,
} from './projects'

const project = (over: Partial<ComposeProject> = {}): ComposeProject => ({
  uuid: 'c0ffee00-0000-4000-8000-000000000001',
  name: 'web',
  description: 'Web stack',
  states: ['up'],
  containers: [
    { service: 'app', image: 'example/app:1', status: 'Up 2 hours' },
    { service: 'db', image: 'example/db:16', status: 'Up 2 hours' },
  ],
  ports: [],
  build: false,
  ...over,
})

const job = (over: Partial<Job> = {}): Job => ({
  id: 'j1',
  kind: 'compose',
  state: 'succeeded',
  owner: 'admin',
  mine: true,
  startedAt: '2026-11-29T10:00:00Z',
  endedAt: '2026-11-29T10:01:00Z',
  outputEnd: 0,
  ...over,
})

describe('컨테이너 관리자', () => {
  it('stateBadges는 실행 중·정지됨 수와 점 색을 정한다', () => {
    expect(stateBadges(project())).toEqual([{ kind: 'running', count: 2, level: 'ok' }])
    const partial = project({
      containers: [
        { service: 'app', image: 'a', status: 'Up 1 minute' },
        { service: 'db', image: 'b', status: 'Exited (1) 1 minute ago' },
      ],
    })
    expect(stateBadges(partial)).toEqual([
      { kind: 'running', count: 1, level: 'ok' },
      { kind: 'stopped', count: 1, level: 'warn' },
    ])
    expect(stateBadges(project({ containers: [{ service: 'a', image: 'a', status: 'Exited (0) 1 hour ago' }] }))).toEqual([
      { kind: 'stopped', count: 1, level: 'idle' },
    ])
    expect(stateBadges(project({ states: ['down'], containers: [] }))).toEqual([{ kind: 'down', count: 0, level: 'none' }])
    expect(stateBadges(project({ states: [], containers: [] }))).toEqual([{ kind: 'optional', count: 0, level: 'none' }])
  })

  it('servicesSummary는 서비스 이름을 겹치지 않게 모으고 이미지는 첫 것과 나머지 수다', () => {
    const p = project({
      containers: [
        { service: 'app', image: 'example/app:1', status: 'Up' },
        { service: 'app', image: 'example/app:1', status: 'Up' },
        { service: 'db', image: 'example/db:16', status: 'Up' },
      ],
    })
    expect(servicesSummary(p)).toEqual({ services: ['app', 'db'], image: 'example/app:1', moreImages: 1 })
    expect(servicesSummary(project({ containers: [] }))).toEqual({ services: [], image: '', moreImages: 0 })
  })

  it('portURL은 호스트에 연 TCP 포트만 링크하고 루프백에만 연 포트는 링크하지 않는다', () => {
    const open = { published: 8080, target: 80, protocol: 'tcp', addresses: ['0.0.0.0', '::'] }
    expect(portLabel(open)).toBe('8080→80/tcp')
    expect(portURL(open, 'nas.example.com')).toBe('http://nas.example.com:8080/')
    expect(portURL({ ...open, addresses: ['127.0.0.1'] }, 'nas.example.com')).toBeNull()
    expect(portURL({ ...open, protocol: 'udp' }, 'nas.example.com')).toBeNull()
    const expose = { published: 0, target: 5432, protocol: 'tcp', addresses: [] }
    expect(portLabel(expose)).toBe('5432/tcp')
    expect(portURL(expose, 'nas.example.com')).toBeNull()
    expect(portURL(open, '')).toBeNull()
  })

  it('matchProject는 이름·설명·서비스·이미지에서 찾는다', () => {
    const p = project()
    expect(matchProject(p, '')).toBe(true)
    expect(matchProject(p, 'STACK')).toBe(true)
    expect(matchProject(p, 'db:16')).toBe(true)
    expect(matchProject(p, 'nothing')).toBe(false)
  })

  it('새 이름은 compose 프로젝트 이름 규칙을 따르고 대소문자만 다른 이름도 겹친다', () => {
    expect(validName('my-app_2')).toBe(true)
    for (const bad of ['', 'My App', 'Web', '-x', 'a/b', 'a.b', 'x'.repeat(65)]) expect(validName(bad)).toBe(false)
    expect(nameTaken([{ name: 'Media' }], 'media')).toBe(true)
    expect(nameTaken([{ name: 'media' }], 'cloud')).toBe(false)
  })

  it('빌드 명령은 고른 프로젝트가 모두 빌드를 쓸 때만 된다', () => {
    expect(commandEnabled('up', [])).toBe(false)
    expect(commandEnabled('up', [{ build: false }])).toBe(true)
    expect(commandEnabled('build', [{ build: true }, { build: false }])).toBe(false)
    expect(commandEnabled('build-nocache', [{ build: true }])).toBe(true)
  })

  it('rejectMark는 거절 문구에서 파일과 줄을 찾는다', () => {
    const body = 'yaml: line 3: found character that cannot start any token\nfailed to load /tmp/compose_check_0a1b/test.yml'
    expect(rejectMark(body, false)).toEqual({ tab: 'body', line: 3 })
    expect(rejectMark('failed to load /tmp/x/test.override.yml: yaml: line 2: bad', false)).toEqual({ tab: 'override', line: 2 })
    expect(rejectMark('yaml: line 9: did not find expected key', true)).toEqual({ tab: 'body', line: 9 })
    expect(rejectMark('yaml: line 9: did not find expected key', false)).toBeNull()
    expect(rejectMark('Please set shared folder for file storage.', true)).toBeNull()
  })

  it('dirtyTabs는 바뀐 파일 탭을, dirtyDraft는 설명까지 본다', () => {
    const saved = { description: 'a', body: 'b', env: '', override: '' }
    expect([...dirtyTabs({ ...saved, env: 'X=1' }, saved)]).toEqual(['env'])
    expect(dirtyDraft({ ...saved, description: 'b' }, saved)).toBe(true)
    expect(dirtyDraft(saved, saved)).toBe(false)
  })

  it('validDescription은 줄 바꿈과 긴 설명을 받지 않는다', () => {
    expect(validDescription('미디어 서버')).toBe(true)
    expect(validDescription('a\nservices:')).toBe(false)
    expect(validDescription('가'.repeat(170))).toBe(true)
    expect(validDescription('가'.repeat(170) + 'abc')).toBe(false)
  })

  it('maskSecrets는 비밀번호처럼 보이는 키의 값만 가린다', () => {
    const segs = maskSecrets('app-1 | DB_PASSWORD=hunter2 user=admin\nAPI_KEY: "a b"\n')
    expect(segs.filter((s) => s.secret).map((s) => s.text)).toEqual(['hunter2', '"a b"'])
    expect(segs.map((s) => s.text).join('')).toBe('app-1 | DB_PASSWORD=hunter2 user=admin\nAPI_KEY: "a b"\n')
    expect(maskSecrets('nothing here')).toEqual([{ text: 'nothing here', secret: false }])
  })

  it('splitLogPrefix는 컨테이너 머리를 나눈다', () => {
    expect(splitLogPrefix('media-1  | ready')).toEqual({ prefix: 'media-1  | ', rest: 'ready' })
    expect(splitLogPrefix('no prefix')).toEqual({ prefix: '', rest: 'no prefix' })
  })

  it('composeJobs와 pickComposeJob은 compose 작업만 고른다', () => {
    const apt = job({ id: 'a', kind: 'apt-update', state: 'running', endedAt: undefined })
    const old = job({ id: 'c1', endedAt: '2026-11-29T09:00:00Z' })
    const newer = job({ id: 'c2', endedAt: '2026-11-29T11:00:00Z' })
    const jobs: JobsResponse = { current: apt, last: newer, recent: [old, newer] }
    expect(composeJobs(jobs)).toMatchObject({ current: null, other: apt })
    expect(composeJobs(jobs).recent.map((j) => j.id)).toEqual(['c2', 'c1'])
    expect(pickComposeJob(jobs, 'c1')?.id).toBe('c1')
    expect(pickComposeJob(jobs, null)?.id).toBe('c2')
    const running = job({ id: 'c3', state: 'running', endedAt: undefined })
    expect(pickComposeJob({ current: running, recent: [old] }, 'c1')?.id).toBe('c1')
    expect(pickComposeJob({ current: running, recent: [old] }, null)?.id).toBe('c3')
    expect(pickComposeJob(null, null)).toBeNull()
  })

  it('lineKind는 단계 머리 줄과 실패 표시를 가린다', () => {
    expect(lineKind('==> media: docker compose up -d')).toBe('head')
    expect(lineKind('*** ERROR #1 ***')).toBe('fail')
    expect(lineKind('*** ERROR #-1 ***  ')).toBe('fail')
    expect(lineKind(' Container media  Started')).toBe('plain')
  })

  it('stepSeconds와 failedSteps는 단계의 시간과 실패한 이름을 준다', () => {
    expect(stepSeconds({ startedAt: '2026-11-29T10:00:00Z', endedAt: '2026-11-29T10:00:04Z' })).toBe(4)
    expect(stepSeconds({ startedAt: '2026-11-29T10:00:00Z' })).toBeNull()
    const steps = [
      { label: 'a', state: 'succeeded' as const },
      { label: 'b', state: 'failed' as const },
      { label: 'c', state: 'unknown' as const },
      { label: 'd', state: 'skipped' as const },
    ]
    expect(failedSteps({ steps })).toEqual(['b', 'c'])
    expect(failedSteps({})).toEqual([])
  })

  it('logPieces는 줄마다 머리를 나누고 비밀 값을 가려 낸다', () => {
    const text = 'web-1  | DB_PASSWORD=hunter2 ok\nno prefix\nweb-1  | done'
    const pieces = logPieces(text)
    expect(pieces.map((p) => p.text).join('')).toBe(text)
    expect(pieces.filter((p) => p.kind === 'prefix').map((p) => p.text)).toEqual(['web-1  | ', 'web-1  | '])
    expect(pieces.filter((p) => p.kind === 'secret').map((p) => p.text)).toEqual(['hunter2'])
  })
})
