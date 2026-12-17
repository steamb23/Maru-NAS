// 파일 작업의 확인 대화상자 내용(휴지통, 영구 삭제).
import { useTranslation } from 'react-i18next'
import { useLanguage } from '../../i18n'
import { formatBytes, formatCount } from '../common/format'
import type { OpItem } from './fileOps'

// LIST는 이름을 보이는 최대 항목 수다.
const LIST = 5

const totalOf = (items: readonly OpItem[]) => items.reduce((sum, i) => sum + i.size, 0)

// DeleteItemsBody는 고른 항목과 크기, 되돌릴 수 있는지를 보인다. mode는 휴지통, 영구 삭제, 휴지통이 없는 디스크다.
export function DeleteItemsBody({ items, mode }: { items: readonly OpItem[]; mode: 'trash' | 'permanent' | 'noTrash' }) {
  const { t } = useTranslation()
  const lang = useLanguage()
  const size = formatBytes(totalOf(items), lang)
  const more = items.length - LIST
  return (
    <div className="du-dialog">
      <ul className="du-dialog-list">
        {items.slice(0, LIST).map((it) => (
          <li key={it.path}>
            <span className="du-ell" title={it.path}>
              {it.name}
            </span>
            <span className="du-mut du-num">{formatBytes(it.size, lang)}</span>
          </li>
        ))}
        {more > 0 && <li className="du-mut">{t('files.delete.more', { total: formatCount(more, lang) })}</li>}
      </ul>
      {mode === 'trash' ? (
        <p className="addon-banner notice">{t('diskUsage.delete.trashNote', { size })}</p>
      ) : (
        <>
          <p>{t(mode === 'noTrash' ? 'files.delete.noTrash' : 'files.delete.permanent')}</p>
          {items.some((i) => i.type === 'dir') && <p>{t('files.delete.folders')}</p>}
          <p>{t('diskUsage.delete.frees', { size })}</p>
        </>
      )}
    </div>
  )
}
