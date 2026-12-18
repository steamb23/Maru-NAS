// text 형식의 정의(formats/index.ts의 목록에 들어간다). 화면은 TextView.tsx다.
import { fetchPreviewBytes } from '../../../api/client'
import { defineFormat } from '../types'
import { TextView } from './TextView'
import { TEXT_LIMIT, decodeText } from './text'

export const textFormat = defineFormat({
  id: 'text',
  labelKey: 'viewer.formats.text',
  icon: 'text-x-generic',
  failedKey: 'viewer.binary',
  load: async (path, info, signal) => decodeText(await fetchPreviewBytes(path, info.size, TEXT_LIMIT, signal), info.size),
  View: TextView,
})
