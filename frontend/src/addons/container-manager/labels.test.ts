import { describe, expect, it } from 'vitest'
import { needsConfirm } from '../common/actionSpec'
import { CONTAINER_COMMANDS, type ContainerCommand } from './containers'
import { COMPOSE_COMMANDS, type ComposeCommand } from './jobs'
import { CONFIRMS, CONTAINER_CONFIRMS } from './labels'

describe('컨테이너 관리자 문구 표', () => {
  it('확인을 묻는 명령은 manifest의 confirm과 같다', () => {
    for (const cmd of Object.keys(COMPOSE_COMMANDS) as ComposeCommand[]) {
      expect(cmd in CONFIRMS, cmd).toBe(needsConfirm('container-manager', cmd))
    }
  })

  it('확인을 묻는 컨테이너 조작은 manifest의 confirm과 같다', () => {
    for (const cmd of Object.keys(CONTAINER_COMMANDS) as ContainerCommand[]) {
      expect(cmd in CONTAINER_CONFIRMS, cmd).toBe(needsConfirm('container-manager', cmd))
    }
    // 정지된 컨테이너 모두 지우기는 창이 따로 묻는다(ContainerManagerWindow의 prune).
    expect(needsConfirm('container-manager', 'container-prune')).toBe(true)
  })
})
