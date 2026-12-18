// media 형식의 정의(formats/index.ts의 목록에 들어간다). 화면은 MediaView.tsx다.
import { PREVIEW_KIND_KEYS } from '../../../files/kinds'
import { defineFormat } from '../types'
import { AudioView, VideoView } from './MediaView'

export const videoFormat = defineFormat({
  id: 'video',
  labelKey: PREVIEW_KIND_KEYS.video,
  icon: 'video-x-generic',
  failedKey: 'viewer.mediaFailed',
  View: VideoView,
})

export const audioFormat = defineFormat({
  id: 'audio',
  labelKey: PREVIEW_KIND_KEYS.audio,
  icon: 'audio-x-generic',
  failedKey: 'viewer.mediaFailed',
  View: AudioView,
})
