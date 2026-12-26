// 미리보기 창의 틀. 파일 탐색기가 고른 파일(viewerStore.ts)을 그 형식의 보기(formats/)로 보인다. 틀은 파일 정보 받기,
// 보안 확인, 오류와 다시 시도, 도구 막대(이전·다음 파일, 이름, 종류·크기, 형식별 단추 자리, 내려받기)를 맡는다. 미디어
// 요소는 오류 본문을 보여 주지 않으므로 먼저 정보를 받아 세션·보안 확인·읽기 권한을 확인한다. 이전·다음 파일(단추, ←/→)은
// siblings.ts가 같은 폴더의 목록에서 찾는다.
import { type KeyboardEvent, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError, type RequiredLevel, fetchFileInfo, filePreviewUrl } from '../api/client'
import type { FileInfo } from '../api/types.gen'
import { formatBytes } from '../addons/common/format'
import { startDownload } from '../files/download'
import { KIND_KEYS, defaultKindOf, kindIcon, kindOf } from '../files/kinds'
import { errorKey } from '../files/messages'
import { affects, onFilesChanged } from '../files/ops'
import { useOpenWithStore } from '../files/openWithStore'
import { dirName } from '../files/paths'
import { useLanguage } from '../i18n'
import { IconImage } from '../icons/IconImage'
import { SecurityGate } from '../security/SecurityGate'
import { VIEWER_FORMATS } from './formats'
import { NO_SIBLINGS, type Siblings, type ViewerFile, findSiblings, stepOfKey } from './siblings'
import { type ViewerTarget, turnTo, useViewerStore } from './viewerStore'

// 상태에는 그 결과를 받은 요청(seq와 다시 시도 횟수)을 함께 둔다. 지금 요청과 다르면 받는 중으로 본다.
type Load = { key: string } & (
  | { status: 'loading' }
  | { status: 'ready'; info: FileInfo; data: unknown }
  | { status: 'error'; err: unknown }
  | { status: 'security'; level?: RequiredLevel }
)

// FOLLOW_MS는 폴더가 바뀐 뒤 이전·다음 파일을 다시 찾기까지 기다리는 시간이다. 바꾼 탐색기 창이 먼저 새로 읽게 해 그
// 목록을 함께 쓴다(files/FilesWindow.tsx의 FOLLOW_MS와 같은 이유).
const FOLLOW_MS = 300

// useSiblings는 지금 파일의 이전·다음 파일이다. 찾는 중이거나 찾지 못하면(권한, 연결) 넘길 파일이 없는 것으로 둔다.
function useSiblings(target: ViewerTarget, attempt: number): Siblings {
  const rules = useOpenWithStore((s) => s.rules)
  const [version, setVersion] = useState(0)
  const [result, setResult] = useState<{ seq: number; siblings: Siblings }>({ seq: 0, siblings: NO_SIBLINGS })
  const { path, view, seq } = target
  useEffect(() => {
    let timer: number | undefined
    const off = onFilesChanged((c) => {
      if (!affects(c, dirName(path))) return
      window.clearTimeout(timer)
      timer = window.setTimeout(() => setVersion((v) => v + 1), FOLLOW_MS)
    })
    return () => {
      off()
      window.clearTimeout(timer)
    }
  }, [path])
  useEffect(() => {
    const ctl = new AbortController()
    findSiblings(path, view, rules, ctl.signal).then(
      (siblings) => {
        if (!ctl.signal.aborted) setResult({ seq, siblings })
      },
      () => {
        if (!ctl.signal.aborted) setResult({ seq, siblings: NO_SIBLINGS })
      },
    )
    return () => ctl.abort()
  }, [path, view, seq, rules, attempt, version])
  return result.seq === seq ? result.siblings : NO_SIBLINGS
}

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
  return <ViewerBody target={target} />
}

// 파일을 넘겨도 도구 막대는 그대로 둔다(이전·다음 단추의 포커스를 지킨다). 파일마다 달라지는 상태에는 key를 함께 두고,
// 형식별 보기는 key로 새로 그린다(확대, 재생 상태).
function ViewerBody({ target }: { target: ViewerTarget }) {
  const { t } = useTranslation()
  const lang = useLanguage()
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<Load>({ key: '', status: 'loading' })
  const [failedKey, setFailedKey] = useState('')
  const [downloadFailure, setDownloadFailure] = useState<{ key: string; err: unknown } | null>(null)
  // tools는 형식별 보기가 단추를 넣는 도구 막대 자리다(ref 콜백으로 받아 다시 그린다).
  const [tools, setTools] = useState<HTMLElement | null>(null)
  const format = VIEWER_FORMATS[target.kind]
  const key = `${target.seq}:${attempt}`
  const failed = failedKey === key
  const downloadError = downloadFailure?.key === key ? downloadFailure.err : null
  const { prev, next } = useSiblings(target, attempt)
  const rootRef = useRef<HTMLDivElement>(null)

  // 파일을 열거나 넘기면 창이 키를 받게 한다(탐색기 목록에 포커스가 남아 있거나, 포커스가 있던 보기가 사라진다).
  useEffect(() => {
    const el = rootRef.current
    if (el && !el.contains(document.activeElement)) el.focus({ preventScroll: true })
  }, [target.seq])

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = stepOfKey(e, e.target instanceof Element ? e.target.tagName : '')
    if (step === 0) return
    e.preventDefault()
    const file = step < 0 ? prev : next
    if (file) turnTo(file)
  }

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
    setDownloadFailure(null)
    startDownload(target.path, target.name).catch((err: unknown) => {
      if (!(err instanceof ApiError && err.status === 401)) setDownloadFailure({ key, err })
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
        key={key}
        target={target}
        info={state.info}
        url={filePreviewUrl(target.path, target.kind)}
        data={state.data}
        tools={tools}
        onFailed={() => setFailedKey(key)}
      />
    )
  }

  // 넘길 파일이 없을 때 disabled로 두면 단추가 포커스와 키를 잃으므로 aria-disabled로 둔다.
  const turnButton = (file: ViewerFile | null, labelKey: 'viewer.previous' | 'viewer.next', icon: 'go-previous-symbolic' | 'go-next-symbolic') => (
    <button
      type="button"
      className="viewer-turn"
      aria-label={t(labelKey)}
      title={file ? `${t(labelKey)}: ${file.name}` : t(labelKey)}
      aria-disabled={!file || undefined}
      onClick={() => file && turnTo(file)}
    >
      <IconImage name={icon} size={16} />
    </button>
  )

  return (
    <div ref={rootRef} className="viewer" tabIndex={-1} onKeyDown={onKeyDown}>
      <div className="viewer-toolbar">
        <div className="viewer-turns">
          {turnButton(prev, 'viewer.previous', 'go-previous-symbolic')}
          {turnButton(next, 'viewer.next', 'go-next-symbolic')}
        </div>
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
