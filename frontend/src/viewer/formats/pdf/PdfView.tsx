// PDF 보기. 브라우저 내장 PDF 뷰어를 창 안 <iframe>으로 연다(백엔드가 PDF에만 sandbox 없는 CSP를 준다).
import type { ViewerFormatProps } from '../types'

export function PdfView({ target, url, onFailed }: ViewerFormatProps<undefined>) {
  return <iframe className="viewer-pdf" src={url} title={target.name} onError={onFailed} />
}
