// image 형식의 정의(formats/index.ts의 목록에 들어간다). 화면은 ImageView.tsx다.
import { PREVIEW_KIND_KEYS } from '../../../files/kinds'
import { defineFormat } from '../types'
import { ImageView } from './ImageView'

export const imageFormat = defineFormat({
  id: 'image',
  labelKey: PREVIEW_KIND_KEYS.image,
  icon: 'image-x-generic',
  failedKey: 'viewer.imageFailed',
  View: ImageView,
})
