// 동영상·오디오 보기. 브라우저 내장 재생기(<video>, <audio>)로 재생하고, 재생하는 동안 세션 활동을 알린다.
import { useEffect, useState } from 'react'
import { reportActivity } from '../../../auth/activity'
import { kindIcon, kindOf } from '../../../files/kinds'
import { IconImage } from '../../../icons/IconImage'
import type { ViewerFormatProps } from '../types'

// ACTIVITY_MS는 재생하는 동안 세션 활동을 알리는 간격이다(입력 없이 보는 동안 세션이 끝나지 않게).
const ACTIVITY_MS = 30_000

// usePlayback은 재생 상태를 받는 미디어 요소의 이벤트이고, 재생하는 동안 세션 활동을 알린다.
function usePlayback() {
  const [playing, setPlaying] = useState(false)
  useEffect(() => {
    if (!playing) return
    const timer = window.setInterval(reportActivity, ACTIVITY_MS)
    return () => window.clearInterval(timer)
  }, [playing])
  return {
    onPlay: () => setPlaying(true),
    onPause: () => setPlaying(false),
    onEnded: () => setPlaying(false),
  }
}

export function VideoView({ url, onFailed }: ViewerFormatProps<undefined>) {
  const playback = usePlayback()
  return (
    <div className="viewer-media">
      <video src={url} controls preload="metadata" onError={onFailed} {...playback} />
    </div>
  )
}

export function AudioView({ target, url, onFailed }: ViewerFormatProps<undefined>) {
  const playback = usePlayback()
  return (
    <div className="viewer-media audio">
      <IconImage name={kindIcon(kindOf({ name: target.name, type: 'file' }))} size={96} />
      <audio src={url} controls preload="metadata" onError={onFailed} {...playback} />
    </div>
  )
}
