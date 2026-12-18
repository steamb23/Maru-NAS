// 텍스트 보기. 앞 1MiB만 범위로 받아 UTF-8로 읽는다(text.ts). NUL 바이트가 있으면 이진 파일이라고 알린다.
import { useTranslation } from 'react-i18next'
import { formatBytes } from '../../../addons/common/format'
import { kindIcon, kindOf } from '../../../files/kinds'
import { useLanguage } from '../../../i18n'
import { IconImage } from '../../../icons/IconImage'
import type { ViewerFormatProps } from '../types'
import { type DecodedText, TEXT_LIMIT } from './text'

export function TextView({ target, data }: ViewerFormatProps<DecodedText>) {
  const { t } = useTranslation()
  const lang = useLanguage()
  if (data.binary) {
    return (
      <div className="viewer-center" role="alert">
        <IconImage name={kindIcon(kindOf({ name: target.name, type: 'file' }))} size={64} />
        <p>{t('viewer.binary')}</p>
      </div>
    )
  }
  return (
    <div className="viewer-text-wrap">
      {data.truncated && (
        <p className="addon-banner notice viewer-banner" role="status">
          <IconImage name="dialog-information-symbolic" size={16} />
          {t('viewer.truncated', { size: formatBytes(TEXT_LIMIT, lang) })}
        </p>
      )}
      <pre className="viewer-text selectable" tabIndex={0}>
        {data.text}
      </pre>
    </div>
  )
}
