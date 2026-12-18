// 미리보기 창의 형식별 보기 목록. 형식 하나는 formats/<형식>/ 폴더 하나다(계약은 types.ts). 형식을 더하려면
// files/kinds.ts의 PreviewKind와 이 목록에 함께 넣는다(빠뜨리면 tsc가 잡는다).
import type { PreviewKind } from '../../files/kinds'
import { imageFormat } from './image'
import { audioFormat, videoFormat } from './media'
import { pdfFormat } from './pdf'
import { textFormat } from './text'
import type { ViewerFormat } from './types'

export const VIEWER_FORMATS: Record<PreviewKind, ViewerFormat> = {
  image: imageFormat,
  video: videoFormat,
  audio: audioFormat,
  pdf: pdfFormat,
  text: textFormat,
}
