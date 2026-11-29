import { describe, expect, it } from 'vitest'
import type { ComposeVolume } from '../../api/types.gen'
import { needsConfirm } from '../common/actionSpec'
import {
  DEFAULT_VOLUME_SORT,
  EMPTY_VOLUME_FORM,
  MASK,
  VOLUME_CONFIRMS,
  type VolumeAction,
  type VolumeForm,
  actionableName,
  byteLength,
  checkVolumeForm,
  cleanOptions,
  dockerOptions,
  groupVolumes,
  inUse,
  matchVolume,
  maxSize,
  nextVolumeSort,
  pruneTargets,
  shortName,
  sizePercent,
  sizeTotals,
  sortVolumes,
  validNewVolumeName,
  validServer,
  volumeGroup,
  volumeInput,
  volumeErrorKey,
  volumeProject,
  volumePruneResult,
  volumeSummary,
} from './volumes'

const ANON_A = 'a'.repeat(64)
const ANON_B = '0123456789abcdef'.repeat(4)

function vol(name: string, over: Partial<ComposeVolume> = {}): ComposeVolume {
  return { name, driver: 'local', mountpoint: `/var/lib/docker/volumes/${name}/_data`, containers: [], anonymous: false, ...over }
}

const compare = (a: string, b: string) => a.localeCompare(b, 'en', { sensitivity: 'base', numeric: true })

describe('볼륨 조작', () => {
  it('확인을 묻는 조작은 manifest의 confirm과 같다', () => {
    const all: VolumeAction[] = ['volume-create', 'volume-remove', 'volume-inspect', 'volume-prune']
    for (const a of all) {
      expect(VOLUME_CONFIRMS.includes(a), a).toBe(needsConfirm('container-manager', a))
    }
  })

  it('조작 대상 이름은 백엔드 형식만 받는다', () => {
    expect(actionableName('media_config')).toBe(true)
    expect(actionableName(ANON_A)).toBe(true)
    expect(actionableName('a')).toBe(true)
    for (const bad of ['', '-x', '.x', 'a b', 'a;b', 'a$b', 'a`b', 'a|b', 'a&b', 'a\nb', 'a/b', 'x'.repeat(256)]) {
      expect(actionableName(bad), JSON.stringify(bad)).toBe(false)
    }
  })
})

describe('표 계산', () => {
  it('쓰는 컨테이너가 있으면 사용 중이다', () => {
    expect(inUse(vol('a', { containers: ['dns-dns-1'] }))).toBe(true)
    expect(inUse(vol('a'))).toBe(false)
  })

  it('이름 없는 볼륨은 앞 12자리로 줄인다', () => {
    expect(shortName(vol(ANON_A, { anonymous: true }))).toBe(`${'a'.repeat(12)}…`)
    expect(shortName(vol('media_config'))).toBe('media_config')
  })

  it('프로젝트는 이름 앞부분이 가장 길게 맞는 프로젝트다', () => {
    const projects = [{ name: 'a' }, { name: 'a_b' }, { name: 'cloud' }, { name: '' }]
    expect(volumeProject('a_b_data', projects)?.name).toBe('a_b')
    expect(volumeProject('a_data', projects)?.name).toBe('a')
    expect(volumeProject('cloud_db', projects)?.name).toBe('cloud')
    expect(volumeProject('cloud_', projects)).toBeUndefined()
    expect(volumeProject('cloudy_db', projects)).toBeUndefined()
    expect(volumeProject('_x', projects)).toBeUndefined()
  })

  it('사용 여부와 이름으로 묶는다', () => {
    const list = [
      vol('used', { containers: ['web'] }),
      vol(ANON_A, { anonymous: true }),
      vol('named'),
      vol(ANON_B, { anonymous: true, containers: ['web'] }),
    ]
    expect(list.map(volumeGroup)).toEqual(['used', 'unusedAnonymous', 'unusedNamed', 'used'])
    const groups = groupVolumes(list)
    expect(groups.map((g) => g.group)).toEqual(['used', 'unusedNamed', 'unusedAnonymous'])
    expect(groups[0].volumes.map((v) => v.name)).toEqual(['used', ANON_B])
    expect(groupVolumes([vol('named')]).map((g) => g.group)).toEqual(['unusedNamed'])
  })

  it('크기 합은 모르는 크기를 따로 센다', () => {
    expect(sizeTotals([vol('a', { size: 10 }), vol('b'), vol('c', { size: 0 })])).toEqual({ count: 3, size: 10, unknown: 1 })
    expect(volumeSummary([vol('a', { size: 5, containers: ['x'] }), vol('b', { size: 7 })])).toEqual({
      count: 2,
      size: 12,
      unused: 1,
    })
  })

  it('막대는 가장 큰 볼륨이 100이다', () => {
    expect(maxSize([vol('a', { size: 50 }), vol('b'), vol('c', { size: 200 })])).toBe(200)
    expect(maxSize([vol('a')])).toBe(0)
    expect(sizePercent(50, 200)).toBe(25)
    expect(sizePercent(200, 200)).toBe(100)
    expect(sizePercent(10, 0)).toBe(0)
    expect(sizePercent(0, 200)).toBe(0)
  })

  it('찾기는 이름·드라이버·쓰는 컨테이너·프로젝트를 본다', () => {
    const v = vol('cloud_data', { containers: ['cloud-app-1'] })
    expect(matchVolume(v, '')).toBe(true)
    expect(matchVolume(v, ' DATA ')).toBe(true)
    expect(matchVolume(v, 'app-1')).toBe(true)
    expect(matchVolume(v, 'local')).toBe(true)
    expect(matchVolume(v, 'cloud', 'cloud')).toBe(true)
    expect(matchVolume(vol('x'), 'proj', 'proj')).toBe(true)
    expect(matchVolume(v, 'media')).toBe(false)
  })

  it('정렬은 크기 큰 것부터가 기본이고 모르는 크기는 뒤에 둔다', () => {
    expect(DEFAULT_VOLUME_SORT).toEqual({ key: 'size', dir: 'desc' })
    const list = [vol('b', { size: 10 }), vol('a'), vol('c', { size: 30 }), vol('d', { size: 10 })]
    const names = (s = DEFAULT_VOLUME_SORT) => sortVolumes(list, s, compare).map((v) => v.name)
    expect(names()).toEqual(['c', 'b', 'd', 'a'])
    expect(names({ key: 'size', dir: 'asc' })).toEqual(['b', 'd', 'c', 'a'])
    expect(names({ key: 'name', dir: 'desc' })).toEqual(['d', 'c', 'b', 'a'])
  })

  it('쓰는 컨테이너 정렬은 없는 볼륨을 뒤에 둔다', () => {
    const list = [vol('a'), vol('b', { containers: ['zeta'] }), vol('c', { containers: ['alpha'] })]
    expect(sortVolumes(list, { key: 'containers', dir: 'asc' }, compare).map((v) => v.name)).toEqual(['c', 'b', 'a'])
    expect(sortVolumes(list, { key: 'containers', dir: 'desc' }, compare).map((v) => v.name)).toEqual(['b', 'c', 'a'])
  })

  it('열 머리글을 누르면 방향을 바꾸거나 그 열의 기본 방향이다', () => {
    expect(nextVolumeSort({ key: 'size', dir: 'desc' }, 'size')).toEqual({ key: 'size', dir: 'asc' })
    expect(nextVolumeSort({ key: 'size', dir: 'desc' }, 'name')).toEqual({ key: 'name', dir: 'asc' })
    expect(nextVolumeSort({ key: 'name', dir: 'asc' }, 'size')).toEqual({ key: 'size', dir: 'desc' })
  })
})

describe('이름 없는 볼륨 모두 지우기', () => {
  it('대상은 쓰는 컨테이너가 없는 이름 없는 볼륨이다', () => {
    const list = [vol(ANON_A, { anonymous: true }), vol(ANON_B, { anonymous: true, containers: ['web'] }), vol('named')]
    expect(pruneTargets(list).map((v) => v.name)).toEqual([ANON_A])
  })

  it('지운 수와 되찾은 공간을 읽는다', () => {
    const out = `Deleted Volumes:\n${ANON_A}\n${ANON_B}\n\nTotal reclaimed space: 1.8GB\n`
    expect(volumePruneResult(out)).toEqual({ count: 2, reclaimed: '1.8GB' })
    expect(volumePruneResult('Total reclaimed space: 0B\n')).toEqual({ count: 0, reclaimed: '0B' })
    expect(volumePruneResult('')).toEqual({ count: 0, reclaimed: null })
  })

  it('docker가 거절한 삭제·정리는 따로 알린다', () => {
    expect(volumeErrorKey('compose_rejected')).toBe('containerManager.volumes.rejected')
    expect(volumeErrorKey('job_busy')).toBe('actions.error.job_busy')
    expect(volumeErrorKey('unknown')).toBe('actions.error.unknown')
  })
})

describe('새 볼륨 양식', () => {
  const form = (over: Partial<VolumeForm>): VolumeForm => ({ ...EMPTY_VOLUME_FORM, ...over })
  const nfs = form({ name: 'music', remote: true, kind: 'nfs', server: '192.0.2.10', path: '/export/music' })
  const cifs = form({
    name: 'backup',
    remote: true,
    kind: 'cifs',
    server: 'nas.example.test',
    share: 'backup',
    username: 'svc',
    password: 'fake-password',
  })

  it('이름 형식', () => {
    expect(validNewVolumeName('ab')).toBe(true)
    expect(validNewVolumeName('a')).toBe(false)
    expect(validNewVolumeName('x'.repeat(128))).toBe(true)
    expect(validNewVolumeName('x'.repeat(129))).toBe(false)
    for (const bad of ['-ab', 'a b', 'a;b', 'a$b', 'a`b', 'a|b', 'a&b', 'a\nb']) {
      expect(validNewVolumeName(bad), JSON.stringify(bad)).toBe(false)
    }
  })

  it('서버는 IP 주소나 호스트 이름이다', () => {
    for (const ok of ['192.0.2.10', '0.0.0.0', '255.255.255.255', 'nas', 'nas01.example.test', '2001:db8::1']) {
      expect(validServer(ok), ok).toBe(true)
    }
    // 마지막 칸이 숫자뿐이면 백엔드(netip.ParseAddr)가 읽는 IPv4 주소여야 한다.
    for (const bad of ['192.0.2.010', '999.1.1.1', '192.0.2', '192.0.2.1.5', '12345', '192.0.2.256']) {
      expect(validServer(bad), bad).toBe(false)
    }
    for (const bad of ['', 'nas;rm', 'a b', '-nas', 'nas_x', '[2001:db8::1]', 'x'.repeat(254)]) {
      expect(validServer(bad), bad).toBe(false)
    }
  })

  it('빈 필수 칸은 오류를 보이지 않지만 만들 수 없다', () => {
    expect(checkVolumeForm(EMPTY_VOLUME_FORM, [])).toEqual({ errors: {}, ok: false })
    expect(checkVolumeForm(form({ name: 'data', remote: true }), [])).toEqual({ errors: {}, ok: false })
    expect(checkVolumeForm(form({ name: 'data' }), [])).toEqual({ errors: {}, ok: true })
    expect(checkVolumeForm(nfs, []).ok).toBe(true)
    expect(checkVolumeForm(cifs, []).ok).toBe(true)
  })

  it('있는 이름과 잘못된 칸을 알린다', () => {
    expect(checkVolumeForm(form({ name: 'data' }), ['data']).errors).toEqual({ name: 'nameTaken' })
    expect(checkVolumeForm(form({ name: 'a;b' }), []).errors).toEqual({ name: 'nameInvalid' })
    expect(checkVolumeForm({ ...nfs, path: 'export' }, []).errors).toEqual({ path: 'pathInvalid' })
    expect(checkVolumeForm({ ...nfs, server: 'a b' }, []).errors).toEqual({ server: 'serverInvalid' })
    expect(checkVolumeForm({ ...cifs, share: 'a/b' }, []).errors).toEqual({ share: 'shareInvalid' })
    expect(checkVolumeForm({ ...cifs, username: 'a,b' }, []).errors).toEqual({ username: 'usernameInvalid' })
    expect(checkVolumeForm({ ...cifs, password: 'a,b' }, []).errors).toEqual({ password: 'passwordComma' })
    expect(checkVolumeForm({ ...cifs, password: 'a\nb' }, []).errors).toEqual({ password: 'passwordInvalid' })
    expect(checkVolumeForm({ ...nfs, options: 'vers=4,,soft' }, []).ok).toBe(true)
    expect(checkVolumeForm({ ...nfs, options: 'vers=4 soft' }, []).errors).toEqual({ options: 'optionsInvalid' })
    expect(checkVolumeForm({ ...cifs, options: 'Password=x' }, []).errors).toEqual({ options: 'optionsReserved' })
  })

  it('길이는 백엔드처럼 UTF-8 바이트로 센다', () => {
    expect(byteLength('가')).toBe(3)
    expect(checkVolumeForm({ ...cifs, share: '가'.repeat(26) }, []).ok).toBe(true)
    expect(checkVolumeForm({ ...cifs, share: '가'.repeat(30) }, []).errors).toEqual({ share: 'shareInvalid' })
    expect(checkVolumeForm({ ...cifs, username: '가'.repeat(86) }, []).errors).toEqual({ username: 'usernameInvalid' })
    expect(checkVolumeForm({ ...cifs, password: '가'.repeat(86) }, []).errors).toEqual({ password: 'passwordInvalid' })
    expect(checkVolumeForm({ ...nfs, path: '/' + '가'.repeat(342) }, []).errors).toEqual({ path: 'pathInvalid' })
    expect(checkVolumeForm({ ...nfs, options: 'a=' + 'é'.repeat(512) }, []).errors).toEqual({ options: 'optionsInvalid' })
  })

  it('원격 공유를 끄면 다른 칸은 보내지 않는다', () => {
    const off = { ...cifs, remote: false }
    expect(checkVolumeForm({ ...off, share: 'a/b' }, []).ok).toBe(true)
    expect(volumeInput(off)).toEqual({ remote: '', server: '', path: '', share: '', username: '', password: '', options: '' })
    expect(dockerOptions(off)).toEqual([])
  })

  it('종류에 맞는 칸만 보낸다', () => {
    expect(volumeInput({ ...nfs, share: 'x', password: 'y', options: ' vers=4 , soft ' })).toEqual({
      remote: 'nfs',
      server: '192.0.2.10',
      path: '/export/music',
      share: '',
      username: '',
      password: '',
      options: 'vers=4,soft',
    })
    expect(volumeInput({ ...cifs, path: '/x' })).toMatchObject({ remote: 'cifs', path: '', share: 'backup', password: 'fake-password' })
  })

  it('미리보기는 비밀번호를 가린다', () => {
    expect(dockerOptions({ ...nfs, options: 'vers=4' })).toEqual(['type=nfs', 'device=:/export/music', 'o=addr=192.0.2.10,vers=4'])
    const lines = dockerOptions(cifs)
    expect(lines).toEqual([
      'type=cifs',
      'device=//nas.example.test/backup',
      `o=addr=nas.example.test,username=svc,password=${MASK}`,
    ])
    expect(lines.join('\n')).not.toContain('fake-password')
  })

  it('옵션 다듬기', () => {
    expect(cleanOptions('')).toEqual({ value: '', error: null })
    expect(cleanOptions('ro, uid=1000 ,')).toEqual({ value: 'ro,uid=1000', error: null })
    expect(cleanOptions("uid='1'").error).toBe('optionsInvalid')
    expect(cleanOptions('addr=10.0.0.1').error).toBe('optionsReserved')
    expect(cleanOptions('x'.repeat(1025)).error).toBe('optionsInvalid')
    // 제어 문자(NUL, DEL, C1)는 백엔드처럼 거절한다.
    for (const code of [0x00, 0x0b, 0x7f, 0x85]) {
      expect(cleanOptions('a=b' + String.fromCharCode(code) + 'c').error, String(code)).toBe('optionsInvalid')
    }
  })
})
