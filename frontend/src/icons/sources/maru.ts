// 마루 NAS가 직접 그린 아이콘(src/icons/original/). 외부 에셋이 아니므로 vendor/icons/에 폴더를 두지 않는다.
// 이름은 freedesktop 이름과 섞이지 않게 maru-로 시작한다(.claude/rules/icons.md의 "직접 그린 아이콘").
import diskUsage from '../original/maru-disk-usage.svg?url'
import type { Icon } from '../types'

export const MARU_ICONS = {
  'maru-disk-usage': { url: diskUsage, kind: 'color' },
} as const satisfies Record<string, Icon>
