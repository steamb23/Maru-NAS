// media 형식의 정의(formats/index.ts의 목록에 들어간다). 화면은 MediaView.tsx다.
import { defineFormat } from '../types'
import { VideoView, AudioView } from './MediaView'

export const videoFormat = defineFormat({
  id: 'video',
  labelKey: 'viewer.formats.video',
  icon: 'video-x-generic',
  failedKey: 'viewer.mediaFailed',
  View: VideoView,
})

export const audioFormat = defineFormat({
  id: 'audio',
  labelKey: 'viewer.formats.audio',
  icon: 'audio-x-generic',
  failedKey: 'viewer.mediaFailed',
  View: AudioView,
})
