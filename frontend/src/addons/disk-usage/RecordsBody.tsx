// 스캔 기록 관리 대화상자의 내용: 대상의 기록을 보고, 열고, 고른 것이나 최신을 뺀 나머지를 지운다.
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { fetchDiskUsageRecords } from '../../api/diskUsage'
import type { DiskUsageRecord } from '../../api/types.gen'
import { useLanguage } from '../../i18n'
import type { Dialogs } from '../../shell/dialogPresets'
import { Cell, type Column, DataTable } from '../common/DataTable'
import { formatBytes, formatCount } from '../common/format'
import { confirmDelete } from './diskDialogs'
import { keepLatest, whenText } from './model'
import { Check, Failed } from './parts'
import { useResource } from './useResource'

// LIST는 확인 화면에 시각을 보이는 최대 기록 수다.
const LIST = 5

export interface RecordsOptions {
  target: string
  name: string
  // baseId는 지금 비교하고 있는 기록이다.
  baseId?: string
  onChanged: () => void
}

export function RecordsBody({ target, baseId, onChanged, dialogs, onOpen, onClose }: RecordsOptions & { dialogs: Dialogs; onOpen: (record: DiskUsageRecord) => void; onClose: () => void }) {
  const { t } = useTranslation()
  const lang = useLanguage()
  const records = useResource(target, (signal) => fetchDiskUsageRecords(target, signal))
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
  const list = records.data ?? []
  const chosen = list.filter((r) => picked.has(r.id))
  const latest = list.find((r) => r.state === 'done' && !r.hidden)?.id
  const keep = keepLatest(list)

  const finish = (done: boolean) => {
    if (!done) return
    setPicked(new Set())
    records.reload()
    onChanged()
  }
  const removeChosen = async () =>
    finish(
      await confirmDelete(
        dialogs,
        t,
        chosen.map((r) => r.id),
        t('diskUsage.records.deleteTitle', { count: chosen.length }),
        <ul className="du-dialog-list">
          {chosen.slice(0, LIST).map((r) => (
            <li key={r.id}>
              <span>{whenText(r.at, lang)}</span>
              <span className="du-mut du-num">{formatBytes(r.size, lang)}</span>
            </li>
          ))}
          {chosen.length > LIST && <li className="du-mut">{t('files.delete.more', { total: formatCount(chosen.length - LIST, lang) })}</li>}
        </ul>,
        t('diskUsage.records.delete'),
      ),
    )
  const removeOld = async () => {
    if (!keep) return
    finish(
      await confirmDelete(
        dialogs,
        t,
        keep.remove,
        t('diskUsage.records.keepTitle'),
        <p>{t('diskUsage.records.keepBody', { count: keep.remove.length, when: whenText(keep.keep.at, lang) })}</p>,
        t('diskUsage.records.keepConfirm', { count: keep.remove.length }),
      ),
    )
  }
  if (records.error) return <Failed error={records.error} onRetry={records.reload} />
  const columns: Column[] = [
    {
      id: 'check',
      label: t('diskUsage.records.pickAll'),
      header: (
        <Check
          checked={list.length > 0 && chosen.length === list.length}
          partial={chosen.length > 0 && chosen.length < list.length}
          disabled={list.length === 0}
          label={t('diskUsage.records.pickAll')}
          onChange={(on) => setPicked(new Set(on ? list.map((r) => r.id) : []))}
        />
      ),
      width: 34,
      fixed: true,
    },
    { id: 'name', label: t('diskUsage.records.when'), flex: true, min: 120 },
    { id: 'mode', label: t('diskUsage.records.mode'), width: 112, min: 64 },
    { id: 'size', label: t('diskUsage.records.size'), align: 'end', width: 92, min: 64 },
    { id: 'stored', label: t('diskUsage.records.stored'), align: 'end', width: 96, min: 64 },
  ]
  return (
    <>
      <div className="du-dialog">
        <div className="du-sub du-num">
          {t('diskUsage.records.summary', {
            count: list.length,
            size: formatBytes(
              list.reduce((sum, r) => sum + r.stored, 0),
              lang,
            ),
          })}
        </div>
        <div className="du-records">
          <DataTable id="disk-usage.records" columns={columns} aria-busy={!records.data}>
            <tbody>
              {list.map((r) => {
                const when = whenText(r.at, lang)
                const on = picked.has(r.id)
                return (
                  <tr key={r.id} className={on ? 'sel' : undefined}>
                    <Cell col="check">
                      <Check
                        checked={on}
                        label={t('diskUsage.records.pick', { when })}
                        onChange={(v) =>
                          setPicked((s) => {
                            const next = new Set(s)
                            if (v) next.add(r.id)
                            else next.delete(r.id)
                            return next
                          })
                        }
                      />
                    </Cell>
                    <Cell col="name" head>
                      <div className="du-cell">
                        {r.hidden ? (
                          <span className="du-nowrap">{when}</span>
                        ) : (
                          <button type="button" className="du-link du-nowrap" title={t('diskUsage.records.open')} onClick={() => onOpen(r)}>
                            {when}
                          </button>
                        )}
                        <RecordBadges record={r} latest={r.id === latest} comparing={r.id === baseId} />
                      </div>
                    </Cell>
                    <Cell col="mode" className="du-mut">
                      <div className="du-ell" title={r.user}>
                        {t(r.mode === 'full' ? 'diskUsage.mode.fullShort' : 'diskUsage.mode.ownShort')}
                        {r.hidden && ` · ${r.user}`}
                      </div>
                    </Cell>
                    <Cell col="size" className={r.state === 'done' ? undefined : 'du-mut'}>{r.state === 'done' ? formatBytes(r.size, lang) : t('diskUsage.records.partial')}</Cell>
                    <Cell col="stored" className="du-mut">{formatBytes(r.stored, lang)}</Cell>
                  </tr>
                )
              })}
            </tbody>
          </DataTable>
          {records.data && list.length === 0 && <p className="du-empty">{t('diskUsage.records.none')}</p>}
        </div>
      </div>
      <div className="modal-buttons du-buttons">
        <button type="button" className="addon-button" disabled={!keep} onClick={() => void removeOld()}>
          {t('diskUsage.records.keepButton')}
        </button>
        <span className="du-spacer" />
        <button type="button" className="addon-button" onClick={onClose}>
          {t('dialog.close')}
        </button>
        <button type="button" className="addon-button danger" disabled={chosen.length === 0} onClick={() => void removeChosen()}>
          {chosen.length === 0 ? t('diskUsage.records.deleteButton') : t('diskUsage.records.deleteCount', { count: chosen.length })}
        </button>
      </div>
    </>
  )
}

function RecordBadges({ record: r, latest, comparing }: { record: DiskUsageRecord; latest: boolean; comparing: boolean }) {
  const { t } = useTranslation()
  return (
    <>
      {latest && <span className="badge du-accent">{t('diskUsage.records.latest')}</span>}
      {r.rescans && r.rescans.length > 0 && <span className="badge">{t('diskUsage.records.rescanned')}</span>}
      {r.state !== 'done' && <span className="badge du-warn">{t(r.state === 'stopped' ? 'diskUsage.records.stopped' : 'diskUsage.records.interrupted')}</span>}
      {comparing && <span className="badge">{t('diskUsage.records.comparing')}</span>}
    </>
  )
}
