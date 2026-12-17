// 옮길 폴더를 묻는 창 범위 대화상자. 고른 폴더, 취소하면 null로 끝난다. 내용은 FolderPicker.tsx.
import { type DialogScope, openDialog } from '../shell/dialogs'
import { type FolderChoice, FolderPicker } from './FolderPicker'

export interface FolderDialogOptions {
  title: string
  confirmLabel: string
  // sources는 옮길 항목의 경로다. 그 자신과 이미 든 폴더는 고를 수 없다.
  sources: readonly string[]
}

export function askFolder(scope: DialogScope, opts: FolderDialogOptions): Promise<FolderChoice | null> {
  return openDialog<FolderChoice>(scope, {
    title: opts.title,
    size: { width: 420 },
    render: (ctl) => <FolderPicker scope={scope} sources={opts.sources} confirmLabel={opts.confirmLabel} onDone={ctl.close} onCancel={ctl.cancel} />,
  })
}
