// Tailscale 창의 조작 상태: 도우미 상태(바꿀 수 있는지), 경로·설정 페이지가 함께 쓰는 초안, 진행 중인 조작, 연결·
// 연결 끊기·로그아웃·로그인·설정 적용. 확인과 로그인은 창 범위 대화상자로 묻는다.
import type { ParseKeys } from 'i18next'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { fetchHelperStatus } from '../../api/client'
import type { HelperStatus, TailscaleData, TailscalePrefs } from '../../api/types.gen'
import { useDialogs } from '../../shell/dialogPresets'
import { actionErrorKey } from '../common/actionErrors'
import { ApplyConfirm } from './ApplyConfirm'
import { LoginDialog } from './LoginDialog'
import * as api from './api'
import { type Draft, type SettingKey, changedKeys, settingsDiff, settingsWarnings } from './settings'

// Busy는 진행 중인 조작이다. settle은 적용이 끝나고 바뀐 설정이 현황에 보일 때까지 기다리는 중이다.
export type Busy = 'connect' | 'disconnect' | 'logout' | 'apply' | 'settle'

export interface Control {
  // block은 이 세션이 Tailscale을 바꿀 수 없는 이유다(null이면 바꿀 수 있다).
  block: ParseKeys | null
  busy: Busy | null
  // disabled는 조작 컨트롤을 막아야 하는지다(block이 있거나 조작이 진행 중).
  disabled: boolean
  prefs: TailscalePrefs | undefined
  draft: Draft
  // set은 초안의 값 하나를 바꾼다. 지금 설정과 같은 값이면 초안에서 뺀다.
  set: <K extends SettingKey>(key: K, value: NonNullable<Draft[K]>) => void
  // update는 초안을 통째로 바꾼다(출구 노드 고르기처럼 값 여럿을 함께 바꿀 때).
  update: (fn: (draft: Draft) => Draft) => void
  changed: ReadonlySet<SettingKey>
  connect: () => void
  disconnect: () => void
  logout: () => void
  apply: () => void
  revert: () => void
}

// SETTLE_UPDATES는 적용한 뒤 현황이 바뀐 설정을 보일 때까지 기다리는 응답 수다. 적용 전에 시작한 주기 요청의 응답이
// 먼저 올 수 있어 한 번으로 정하지 않는다. CLI가 값을 고쳐 쓰면 차이가 남으므로 이만큼 받은 뒤에는 초안을 버린다.
const SETTLE_UPDATES = 3

export function useControl(data: TailscaleData | null, refresh: () => void): Control {
  const { t } = useTranslation()
  const dialogs = useDialogs()
  const [helper, setHelper] = useState<HelperStatus | null>(null)
  const [draft, setDraft] = useState<Draft>({})
  const [busy, setBusy] = useState<Busy | null>(null)
  const [settle, setSettle] = useState<{ data: TailscaleData | null; left: number } | null>(null)
  const prefs = data?.prefs

  useEffect(() => {
    const ctl = new AbortController()
    fetchHelperStatus(ctl.signal).then(setHelper, () => {})
    return () => ctl.abort()
  }, [])

  // 적용한 뒤 새 현황을 받을 때마다 초안이 반영되었는지 본다(렌더 중 상태 맞추기).
  if (settle && data !== settle.data) {
    const done = !prefs || Object.keys(settingsDiff(prefs, draft)).length === 0 || settle.left <= 1
    if (done) {
      setSettle(null)
      setDraft({})
      setBusy(null)
    } else {
      setSettle({ data, left: settle.left - 1 })
    }
  }

  const block = api.controlBlock(helper)
  const disabled = block !== null || busy !== null

  // fail은 조작 실패를 알리고 도우미 상태를 다시 받는다(다시 로그인해야 하는 경우 등).
  const fail = async (err: unknown) => {
    fetchHelperStatus().then(setHelper, () => {})
    await dialogs.alert({ title: t('tailscale.error.title'), message: t(actionErrorKey(api.errorCode(err))) })
  }

  const remoteNote = data?.viaTailnet ? <span className="ts-dialog-warn">{t('tailscale.remoteWarning')}</span> : null

  const connect = async () => {
    if (disabled) return
    setBusy('connect')
    let url: string | undefined
    try {
      const res = await api.connect(dialogs.scope, setHelper)
      url = res?.authUrl
      if (res) refresh()
    } catch (err) {
      setBusy(null)
      await fail(err)
      return
    }
    setBusy(null)
    if (url) {
      const login = url
      await dialogs.open<true>({
        title: t('tailscale.login.title'),
        size: { width: 400 },
        render: (ctl) => <LoginDialog url={login} onDone={() => ctl.close(true)} />,
        footer: (ctl) => (
          <button type="button" className="addon-button" onClick={ctl.cancel}>
            {t('dialog.cancel')}
          </button>
        ),
      })
      refresh()
    }
  }

  const disconnect = async () => {
    if (disabled) return
    const ok = await dialogs.confirm({
      title: t('tailscale.disconnect.title'),
      message: (
        <>
          {t('tailscale.disconnect.message')}
          {remoteNote}
        </>
      ),
      confirmLabel: t('tailscale.disconnect.confirm'),
      danger: true,
    })
    if (ok) await run('disconnect', () => api.disconnect(dialogs.scope, setHelper))
  }

  const logout = async () => {
    if (disabled) return
    const ok = await dialogs.confirm({
      title: t('tailscale.logout.title'),
      message: (
        <>
          {t('tailscale.logout.message')}
          {remoteNote}
        </>
      ),
      confirmLabel: t('tailscale.logout.confirm'),
      danger: true,
    })
    if (ok) await run('logout', () => api.logout(dialogs.scope, setHelper))
  }

  // run은 결과를 돌려주지 않는 조작(연결 끊기, 로그아웃)을 보낸다.
  const run = async (kind: Busy, req: () => Promise<boolean>) => {
    setBusy(kind)
    try {
      if (await req()) refresh()
    } catch (err) {
      await fail(err)
    } finally {
      setBusy(null)
    }
  }

  const apply = async () => {
    if (disabled || !prefs || !data) return
    const diff = settingsDiff(prefs, draft)
    const count = Object.keys(diff).length
    if (count === 0) return
    const warnings = settingsWarnings(prefs, diff, data)
    const ok = await dialogs.confirm({
      title: t('tailscale.apply.title', { count }),
      message: <ApplyConfirm data={data} prefs={prefs} diff={diff} warnings={warnings} />,
      confirmLabel: t('tailscale.apply.confirm'),
      danger: warnings.length > 0,
      size: { width: 420 },
    })
    if (!ok) return
    setBusy('apply')
    try {
      if (await api.applySettings(dialogs.scope, diff, setHelper)) {
        // 바뀐 설정이 현황에 보일 때까지 초안을 남겨 옛 값이 잠깐 보이지 않게 한다.
        setBusy('settle')
        setSettle({ data, left: SETTLE_UPDATES })
        refresh()
        return
      }
    } catch (err) {
      setBusy(null)
      await fail(err)
      return
    }
    setBusy(null)
  }

  const set = <K extends SettingKey>(key: K, value: NonNullable<Draft[K]>) => {
    setDraft((d) => {
      const next = { ...d, [key]: value }
      if (prefs && !changedKeys(prefs, next).has(key)) delete next[key]
      return next
    })
  }

  return {
    block,
    busy,
    disabled,
    prefs,
    draft,
    set,
    update: setDraft,
    changed: prefs ? changedKeys(prefs, draft) : new Set(),
    connect: () => void connect(),
    disconnect: () => void disconnect(),
    logout: () => void logout(),
    apply: () => void apply(),
    revert: () => setDraft({}),
  }
}
