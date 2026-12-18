// 이미지 보기. 기본은 창에 맞추고, 이미지나 도구 막대 단추를 누르면 실제 크기로 보며 스크롤한다.
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { ViewerFormatProps } from '../types'

export function ImageView({ target, url, tools, onFailed }: ViewerFormatProps<undefined>) {
  const { t } = useTranslation()
  const [actual, setActual] = useState(false)
  const toggle = () => setActual((a) => !a)
  return (
    <>
      {tools &&
        createPortal(
          <button type="button" className="addon-button" aria-pressed={actual} onClick={toggle}>
            {actual ? t('viewer.fit') : t('viewer.actualSize')}
          </button>,
          tools,
        )}
      <div className={actual ? 'viewer-image actual' : 'viewer-image'}>
        <img
          src={url}
          alt={target.name}
          draggable={false}
          onError={onFailed}
          onClick={toggle}
          title={actual ? t('viewer.fit') : t('viewer.actualSize')}
        />
      </div>
    </>
  )
}
