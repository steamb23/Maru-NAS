// 미리보기 창의 형식별 보기 계약. 창의 틀(ViewerWindow.tsx)은 파일 정보 받기, 보안 확인, 오류, 도구 막대, 내려받기를
// 맡고, 형식마다 내용을 받고(load) 그리는 일(View)만 formats/<형식>/에 둔다. 형식을 고치거나 새 보기로 바꿀 때 그
// 폴더만 고치면 되게 나눈다. 목록은 formats/index.ts다.
import type { ParseKeys } from 'i18next'
import type { ComponentType } from 'react'
import type { FileInfo } from '../../api/types.gen'
import type { PreviewKind } from '../../files/kinds'
import type { IconName } from '../../icons/resolver'
import type { ViewerTarget } from '../viewerStore'

export interface ViewerFormatProps<D> {
  target: ViewerTarget
  info: FileInfo
  // url은 이 형식으로 보내는 미리보기 주소다(<img>, <video> 등의 src).
  url: string
  // data는 load의 결과다. load가 없으면 undefined다.
  data: D
  // tools는 도구 막대에서 형식이 단추를 넣는 자리다(createPortal). 처음 그릴 때는 null일 수 있다.
  tools: HTMLElement | null
  // onFailed는 브라우저가 내용을 그리거나 재생하지 못했을 때 부른다. 틀이 failedKey 문구를 보인다.
  onFailed: () => void
}

export interface ViewerFormat<D = unknown> {
  id: PreviewKind
  // labelKey는 형식의 이름이다("다른 형식으로 열기" 메뉴, 설정의 파일 형식, 도구 막대).
  labelKey: ParseKeys
  icon: IconName
  // failedKey는 onFailed 뒤에 보이는 문구다.
  failedKey: ParseKeys
  // load는 파일 정보를 받은 뒤 더 받을 내용이다(텍스트의 앞부분 등). 오류는 틀이 정보 오류처럼 보인다.
  load?: (path: string, info: FileInfo, signal: AbortSignal) => Promise<D>
  View: ComponentType<ViewerFormatProps<D>>
}

// defineFormat은 형식 하나를 목록에 넣을 수 있는 모양으로 바꾼다(load 결과의 타입을 형식 안에 가둔다).
export function defineFormat<D>(format: ViewerFormat<D>): ViewerFormat {
  return format as unknown as ViewerFormat
}
