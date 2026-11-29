import { describe, expect, it } from 'vitest'
import { needsConfirm } from '../common/actionSpec'
import { COMPOSE_COMMANDS, type ComposeCommand } from './jobs'
import { CONFIRMS } from './labels'

describe('컨테이너 관리자 문구 표', () => {
  it('확인을 묻는 명령은 manifest의 confirm과 같다', () => {
    for (const cmd of Object.keys(COMPOSE_COMMANDS) as ComposeCommand[]) {
      expect(cmd in CONFIRMS, cmd).toBe(needsConfirm('container-manager', cmd))
    }
  })
})
