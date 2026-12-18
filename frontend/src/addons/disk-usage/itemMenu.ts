// 결과의 항목 메뉴에 함께 쓰는 항목(폴더 보기, 파일 표).
import type { ParseKeys } from 'i18next'
import type { ContextMenuItem } from '../../shell/contextMenu'
import type { OpItem } from './fileOps'
import { canOpen } from './useBlocked'

// openFilesItem은 "파일 탐색기에서 열기"다.
export const openFilesItem = (it: OpItem, reason: ParseKeys | null | undefined, onOpenFiles: (item: OpItem) => void): ContextMenuItem => ({
  kind: 'action',
  id: 'open',
  labelKey: 'diskUsage.item.openFiles',
  icon: 'folder-open-symbolic',
  disabled: !canOpen(reason),
  onSelect: () => onOpenFiles(it),
})

// copyPathItems는 경로 복사와 그 앞의 구분선이다. 클립보드를 쓸 수 없으면(HTTP로 열었을 때) 비어 있다.
export function copyPathItems(path: string): ContextMenuItem[] {
  if (!navigator.clipboard) return []
  return [
    { kind: 'separator', id: 's2' },
    { kind: 'action', id: 'copy', labelKey: 'diskUsage.item.copyPath', icon: 'edit-copy-symbolic', onSelect: () => void navigator.clipboard.writeText(path).catch(() => {}) },
  ]
}
