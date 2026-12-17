// 아래 막대: 고른 항목의 크기와 파일 작업 단추. 다룰 수 없으면 이유를 보이고 단추를 막는다.
import type { ParseKeys } from 'i18next'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useLanguage } from '../../i18n'
import { IconImage } from '../../icons/IconImage'
import { formatCount } from '../common/format'
import type { OpItem } from './fileOps'
import { canOpen } from './useBlocked'
import type { DiskOps } from './useDiskOps'

interface Props {
  items: readonly OpItem[]
  blocked: ParseKeys | null | undefined
  ops: DiskOps
  // idle은 고른 것이 없을 때의 내용이다.
  idle: ReactNode
  // label은 고른 것의 설명이다(이름과 크기).
  label: ReactNode
  onOpen?: () => void
}

export function SelectionBar({ items, blocked, ops, idle, label, onOpen }: Props) {
  const { t } = useTranslation()
  const lang = useLanguage()
  if (ops.running) {
    const r = ops.running
    return (
      <div className="du-foot" role="status">
        <span className="du-spin" aria-hidden="true" />
        <span>{t(r.labelKey)}</span>
        <span className="du-mut du-num">
          {formatCount(r.done, lang)} / {formatCount(r.total, lang)}
        </span>
        <span className="du-spacer" />
        <button type="button" className="du-tool" title={t('files.ops.stopHint')} onClick={ops.stop}>
          {t('files.ops.stop')}
        </button>
      </div>
    )
  }
  if (items.length === 0) return <div className="du-foot">{idle}</div>
  const off = blocked !== null
  return (
    <div className="du-foot">
      <div className="du-foot-text">
        <div className="du-foot-label">{label}</div>
        {blocked && (
          <span className="du-foot-note" role="status">
            {t(blocked)}
          </span>
        )}
      </div>
      <button type="button" className="du-tool" disabled={off} title={t('files.delete.trashButton')} onClick={() => void ops.trash(items)}>
        <IconImage name="user-trash-symbolic" size={16} />
        <span className="du-tool-label">{t('files.delete.trashButton')}</span>
      </button>
      <button type="button" className="du-tool" disabled={off} title={t('diskUsage.move.open')} onClick={() => void ops.move(items)}>
        <IconImage name="go-next-symbolic" size={16} />
        <span className="du-tool-label">{t('diskUsage.move.open')}</span>
      </button>
      {onOpen && (
        <button type="button" className="du-tool" disabled={!canOpen(blocked)} title={t('diskUsage.item.openFiles')} onClick={onOpen}>
          <IconImage name="folder-open-symbolic" size={16} />
          <span className="du-tool-label">{t('diskUsage.item.openFiles')}</span>
        </button>
      )}
    </div>
  )
}
