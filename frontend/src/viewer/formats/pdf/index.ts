// pdf 형식의 정의(formats/index.ts의 목록에 들어간다). 화면은 PdfView.tsx다.
import { defineFormat } from '../types'
import { PdfView } from './PdfView'

export const pdfFormat = defineFormat({
  id: 'pdf',
  labelKey: 'viewer.formats.pdf',
  icon: 'application-pdf',
  failedKey: 'viewer.pdfFailed',
  View: PdfView,
})
