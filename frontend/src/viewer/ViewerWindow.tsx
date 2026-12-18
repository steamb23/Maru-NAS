// 미리보기 창의 틀. 파일 탐색기가 고른 파일(viewerStore.ts)을 그 형식의 보기(formats/)로 보인다. 틀은 파일 정보 받기,
// 보안 확인, 오류와 다시 시도, 도구 막대(이름, 종류·크기, 형식별 단추 자리, 내려받기)를 맡는다. 미디어 요소는 오류
// 본문을 보여 주지 않으므로 먼저 정보를 받아 세션·보안 확인·읽기 권한을 확인한다.
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError, type RequiredLevel, fetchFileInfo, filePreviewUrl } from '../api/client'
import type { FileInfo } from '../api/types.gen'
import { formatBytes } from '../addons/common/format'
import { startDownload } from '../files/download'
import { KIND_KEYS, defaultKindOf, kindIcon, kindOf } from '../files/kinds'
import { errorKey } from '../files/messages'
import { useLanguage } from '../i18n'
import { IconImage } from '../icons/IconImage'
import { SecurityGate } from '../security/SecurityGate'
import { VIEWER_FORMATS } from './formats'
import { type ViewerTarget, useViewerStore } from './viewerStore'

// 상태에는 그 결과를 받은 요청(seq와 다시 시도 횟수)을 함께 둔다. 지금 요청과 다르면 받는 중으로 본다.
type Load = { key: string } & (
  | { status: 'loading' }
  | { status: 'ready'; info: FileInfo; data: unknown }
  | { status: 'error'; err: unknown }
  | { status: 'security'; level?: RequiredLevel }
)

export function ViewerWindow() {
  const { t } = useTranslation()
  const target = useViewerStore((s) => s.target)
  if (!target) {
    return (
      <div className="viewer-center">
        <p>{t('viewer.empty')}</p>
      </div>
    )
  }
  // 파일이 바뀌면 상태(형식별 보기의 확대, 재생 오류)를 새로 둔다.
  return <ViewerBody key={target.seq} target={target} />
}

function ViewerBody({ target }: { target: ViewerTarget }) {
  const { t } = useTranslation()
  const lang = useLanguage()
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<Load>({ key: '', status: 'loading' })
  const [failed, setFailed] = useState(false)
  const [downloadError, setDownloadError] = useState<unknown>(null)
  // tools는 형식별 보기가 단추를 넣는 도구 막대 자리다(ref 콜백으로 받아 다시 그린다).
  const [tools, setTools] = useState<HTMLElement | null>(null)
  const format = VIEWER_FORMATS[target.kind]
  const key = `${target.seq}:${attempt}`

  useEffect(() => {
    const ctl = new AbortController()
    const run = async () => {
      const info = await fetchFileInfo(target.path, ctl.signal)
      if (info.access && !info.access.read) throw new ApiError(403, `${target.path}: not readable`, 'permission_denied')
      const data = format.load ? await format.load(target.path, info, ctl.signal) : undefined
      return { info, data }
    }
    run().then(
      (r) => setResult({ key, status: 'ready', ...r }),
      (err: unknown) => {
        if (ctl.signal.aborted) return
        if (err instanceof ApiError && err.code === 'security_required') setResult({ key, status: 'security', level: err.required })
        else setResult({ key, status: 'error', err })
      },
    )
    return () => ctl.abort()
  }, [key, target, format])
  const state: Load = result.key === key ? result : { key, status: 'loading' }

  const download = () => {
    setDownloadError(null)
    startDownload(target.path, target.name).catch((err: unknown) => {
      if (!(err instanceof ApiError && err.status === 401)) setDownloadError(err)
    })
  }

  const info = state.status === 'ready' ? state.info : null
  const kind = kindOf({ name: target.name, type: 'file' })
  // 확장자로 정한 보기와 다른 형식으로 열었으면("다른 형식으로 열기", 연결) 도구 막대에 그 형식을 보인다.
  const forced = defaultKindOf(target.name) !== target.kind

  let body
  if (state.status === 'loading') {
    body = <div className="viewer-center" aria-busy="true" />
  } else if (state.status === 'security') {
    body = (
      <SecurityGate messageKey="viewer.security" target="files" level={state.level} onVerified={() => setAttempt((n) => n + 1)} />
    )
  } else if (state.status === 'error') {
    body = (
      <div className="viewer-center" role="alert">
        <p>{t(errorKey(state.err))}</p>
        <button type="button" className="addon-button" onClick={() => setAttempt((n) => n + 1)}>
          {t('files.errors.retry')}
        </button>
      </div>
    )
  } else if (failed) {
    body = (
      <div className="viewer-center" role="alert">
        <IconImage name={kindIcon(kind)} size={64} />
        <p>{t(format.failedKey)}</p>
      </div>
    )
  } else {
    const View = format.View
    body = (
      <View
        target={target}
        info={state.info}
        url={filePreviewUrl(target.path, target.kind)}
        data={state.data}
        tools={tools}
        onFailed={() => setFailed(true)}
      />
    )
  }

  return (
    <div className="viewer">
      <div className="viewer-toolbar">
        <IconImage name={forced ? format.icon : kindIcon(kind)} size={20} />
        <div className="viewer-title">
          <strong title={target.path}>{target.name}</strong>
          <span>
            {t(forced ? format.labelKey : KIND_KEYS[kind])}
            {info ? ` · ${formatBytes(info.size, lang)}` : ''}
          </span>
        </div>
        <div className="viewer-tools" ref={setTools} />
        <button type="button" className="addon-button" disabled={!info} onClick={download}>
          <IconImage name="download-symbolic" size={16} />
          {t('files.info.download')}
        </button>
      </div>
      {downloadError !== null && (
        <p className="addon-banner viewer-banner" role="alert">
          {t(errorKey(downloadError))}
        </p>
      )}
      <div className="viewer-body">{body}</div>
    </div>
  )
}
