// 디스크 용량 분석의 대화상자를 여는 함수: 스캔 방식, 이동할 폴더, 스캔 기록, 기록 지우기 확인.
import type { TFunction } from 'i18next'
import type { ReactNode } from 'react'
import { deleteDiskUsageRecords } from '../../api/diskUsage'
import type { DiskUsageRecord, DiskUsageTarget } from '../../api/types.gen'
import type { Dialogs } from '../../shell/dialogPresets'
import { type DialogScope, openDialog } from '../../shell/dialogs'
import { FolderPicker, type MoveTarget } from './FolderPicker'
import { ModeBody } from './ModeBody'
import { RecordsBody, type RecordsOptions } from './RecordsBody'
import type { OpItem } from './fileOps'
import { type Mode, errorKey } from './model'

// chooseMode는 대상의 스캔 방식을 묻는다. 내 권한으로만 스캔할 수 있으면 묻지 않는다. 전체 스캔만 할 수 있어도 무엇을
// 저장하는지 알리려고 묻는다. 취소하면 null이다.
export function chooseMode(scope: DialogScope, t: TFunction, target: DiskUsageTarget, name: string, initial: Mode): Promise<Mode | null> {
  if (!target.full) return Promise.resolve('own')
  return openDialog<Mode>(scope, {
    title: t('diskUsage.mode.title', { name }),
    size: { width: 420 },
    render: (ctl) => <ModeBody modes={target.own ? ['full', 'own'] : ['full']} initial={target.own ? initial : 'full'} onDone={ctl.close} onCancel={ctl.cancel} />,
  })
}

// askMoveTarget은 옮길 폴더를 묻는다. 취소하면 null이다.
export function askMoveTarget(scope: DialogScope, t: TFunction, items: readonly OpItem[]): Promise<MoveTarget | null> {
  return openDialog<MoveTarget>(scope, {
    title: items.length === 1 ? t('diskUsage.move.titleOne', { name: items[0].name }) : t('diskUsage.move.titleMany', { count: items.length }),
    size: { width: 420 },
    render: (ctl) => <FolderPicker scope={scope} items={items} onDone={ctl.close} onCancel={ctl.cancel} />,
  })
}

// manageRecords는 기록 관리 대화상자를 연다. 연 기록으로, 그냥 닫으면 null로 끝난다.
export function manageRecords(dialogs: Dialogs, t: TFunction, opts: RecordsOptions): Promise<DiskUsageRecord | null> {
  return dialogs.open<DiskUsageRecord>({
    title: t('diskUsage.records.title', { name: opts.name }),
    size: { width: 620 },
    render: (ctl) => <RecordsBody {...opts} dialogs={dialogs} onOpen={ctl.close} onClose={ctl.cancel} />,
  })
}

// confirmDelete는 묻고 지운다. 지웠으면 true다.
export async function confirmDelete(dialogs: Dialogs, t: TFunction, ids: readonly string[], title: string, message: ReactNode, confirmLabel: string): Promise<boolean> {
  const ok = await dialogs.confirm({
    title,
    message: (
      <div className="du-dialog">
        {message}
        <p>{t('diskUsage.records.deleteNote')}</p>
      </div>
    ),
    confirmLabel,
    danger: true,
    size: { width: 400 },
  })
  if (!ok) return false
  try {
    await deleteDiskUsageRecords(ids)
    return true
  } catch (err) {
    await dialogs.alert({ title: t('diskUsage.records.deleteFailed'), message: t(errorKey(err)) })
    return false
  }
}
