// 로그인 대화상자: tailscale up이 준 로그인 주소를 QR·링크·복사로 보이고, 로그인이 끝날 때(Running, 또는 관리
// 콘솔 승인 대기)까지 상태를 자주 받아 기다린다. 주소는 이 컴포넌트의 props에만 있고 저장·기록하지 않는다.
// QR 라이브러리(uqr)는 이 대화상자를 열 때만 내려받는다.
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { qrPath } from '../../security/messages'
import { CopyButton } from '../../shell/CopyButton'
import { useTailscaleLoginWatch } from './useTailscale'

interface Qr {
  size: number
  path: string
}

export function LoginDialog({ url, onDone }: { url: string; onDone: () => void }) {
  const { t } = useTranslation()
  const { data } = useTailscaleLoginWatch()
  const [qr, setQr] = useState<Qr | null>(null)
  const state = data?.backendState

  useEffect(() => {
    let live = true
    import('uqr').then(
      ({ encode }) => {
        const r = encode(url, { ecc: 'M', border: 2 })
        if (live) setQr({ size: r.size, path: qrPath(r.data) })
      },
      () => {
        // QR을 그리지 못해도 주소를 열거나 복사할 수 있다.
      },
    )
    return () => {
      live = false
    }
  }, [url])

  useEffect(() => {
    if (state === 'Running' || state === 'NeedsMachineAuth') onDone()
  }, [state, onDone])

  return (
    <div className="ts-login">
      <p className="modal-message">{t('tailscale.login.message')}</p>
      {qr && (
        <svg
          className="ts-login-qr"
          viewBox={`0 0 ${qr.size} ${qr.size}`}
          role="img"
          aria-label={t('tailscale.login.qr')}
          shapeRendering="crispEdges"
        >
          <rect width={qr.size} height={qr.size} fill="#fff" />
          <path d={qr.path} fill="#000" />
        </svg>
      )}
      <div className="ts-command ts-login-url">
        <pre className="selectable">{url}</pre>
        <CopyButton text={url} label={t('tailscale.login.copy')} />
      </div>
      <a className="addon-button primary" href={url} target="_blank" rel="noopener noreferrer">
        {t('tailscale.login.open')}
      </a>
      <p className="ts-dialog-warn">{t('tailscale.login.warning')}</p>
      <p className="ts-login-waiting" role="status">
        <span className="ts-spinner" aria-hidden="true" />
        {t('tailscale.login.waiting')}
      </p>
    </div>
  )
}
