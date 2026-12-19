// 토스트: 새 알림을 화면 오른쪽 아래(작업표시줄 위)에 잠깐 띄운다(시안 T). 최근 것이 아래(작업표시줄 쪽)이고,
// 한 번에 TOAST_VISIBLE개까지 보이며 나머지는 "+N개 더"로 접는다. 정보·성공·경고는 시간이 지나면 내려가고
// (읽지 않은 채로 알림 센터에 남는다), 오류는 닫을 때까지 둔다. 포인터나 포커스가 토스트 위에 있으면 멈춘다.
// 닫거나 동작을 누르면 그 알림을 읽음으로 둔다. 토스트는 포커스를 가져가지 않는다.
// 모바일 셸에서는 화면 폭으로 가장 최근 것 하나만 보이고(TOAST_VISIBLE_MOBILE), 아래로 밀어 내린다.
import { type PointerEvent, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { NoticeAction } from '../api/types.gen'
import { useLanguage } from '../i18n'
import { IconImage } from '../icons/IconImage'
import {
  type Item,
  TOAST_VISIBLE,
  TOAST_VISIBLE_MOBILE,
  resolveItem,
  toastDuration,
  visibleToasts,
} from '../notifications/items'
import { LEVEL_ICONS, actionLabel, textParams } from '../notifications/messages'
import { type ActionContext, type Toast, actionAvailable } from '../notifications/model'
import { useNotificationStore } from '../notifications/store'
import { TOAST_ENTER_FROM, TOAST_ENTER_MS, TOAST_SHOWN } from './notificationAnim'
import { toastSwipeDismisses } from './mobileShell'
import { useMobileShellStore } from './mobileShellStore'
import { useNoticeActionContext } from './noticeAction'
import { animationsEnabled } from './useWindowAnimation'
import { EASING } from './windowAnim'

// onAction은 알림의 동작을 실행한다. 데스크톱 크기가 필요해 Desktop이 넘긴다.
export function ToastLayer({
  inert,
  onAction,
}: {
  inert: boolean
  onAction: (action: NoticeAction, job?: string) => void
}) {
  const { t } = useTranslation()
  const toasts = useNotificationStore((s) => s.toasts)
  const notices = useNotificationStore((s) => s.notices)
  const events = useNotificationStore((s) => s.events)
  const ctx = useNoticeActionContext()
  const [expanded, setExpanded] = useState(false)
  // 포인터가 위에 있거나 안에 포커스가 있으면 시간을 멈춘다.
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const mobile = useMobileShellStore((s) => s.mobile)
  const limit = mobile ? TOAST_VISIBLE_MOBILE : TOAST_VISIBLE
  // 접을 것이 없어지면 펼침도 푼다.
  if (expanded && toasts.length <= limit) setExpanded(false)
  const { shown, hidden } = visibleToasts(toasts, expanded, limit)
  const { dismissToast } = useNotificationStore.getState()

  return (
    <section
      className={hovered || focused ? 'toast-layer paused' : 'toast-layer'}
      aria-label={t('notifications.toasts')}
      inert={inert}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false)
      }}
    >
      {hidden > 0 && (
        <button type="button" className="toast-pill" aria-expanded={false} onClick={() => setExpanded(true)}>
          {t('notifications.more', { count: hidden })}
        </button>
      )}
      {expanded && (
        <div className="toast-controls">
          <button type="button" className="toast-pill" aria-expanded={true} onClick={() => setExpanded(false)}>
            {t('notifications.collapse')}
          </button>
          <button type="button" className="toast-pill" onClick={() => toasts.forEach((x) => dismissToast(x.key))}>
            {t('notifications.closeAll')}
          </button>
        </div>
      )}
      <ol className="toast-list" aria-live="polite">
        {shown.map((toast) => {
          const item = resolveItem(toast.ref, notices, events)
          return (
            item && (
              <ToastCard
                key={toast.key}
                toast={toast}
                item={item}
                ctx={ctx}
                swipe={mobile}
                onAction={(action) => {
                  dismissToast(toast.key)
                  onAction(action, item.job)
                }}
              />
            )
          )
        })}
      </ol>
    </section>
  )
}

interface CardProps {
  toast: Toast
  item: Item
  ctx: ActionContext
  // 아래로 밀어 내릴 수 있는지(모바일 셸)
  swipe: boolean
  onAction: (action: NoticeAction) => void
}

// 이 거리 넘게 아래로 움직여야 밀기로 본다. 그 전에는 토스트 안 단추의 누르기다.
const SWIPE_SLOP = 8

interface Swipe {
  pointerId: number
  y0: number
  t0: number
  dy: number
  moving: boolean
}

function ToastCard({ toast, item, ctx, swipe, onAction }: CardProps) {
  const { t } = useTranslation()
  const lang = useLanguage()
  const ref = useRef<HTMLLIElement>(null)
  const { text, action } = item
  const params = textParams(text, lang)
  const duration = toastDuration(toast.level)

  // 처음 그릴 때 작업표시줄 쪽에서 떠오른다.
  useLayoutEffect(() => {
    if (animationsEnabled()) ref.current?.animate([TOAST_ENTER_FROM, TOAST_SHOWN], { duration: TOAST_ENTER_MS, easing: EASING })
  }, [])

  const { dismissToast, expireToast } = useNotificationStore.getState()

  // 아래로 밀기: 손가락을 따라 내려가며 흐려지고, 놓을 때 충분히 밀었으면 내리고 아니면 제자리로 돌아온다.
  const drag = useRef<Swipe | null>(null)
  const endSwipe = (e: PointerEvent<HTMLLIElement>, cancelled: boolean) => {
    const d = drag.current
    if (!d || d.pointerId !== e.pointerId) return
    drag.current = null
    if (!d.moving) return
    const el = e.currentTarget
    const velocity = d.dy / Math.max(1, e.timeStamp - d.t0)
    if (!cancelled && toastSwipeDismisses(d.dy, velocity)) {
      dismissToast(toast.key)
      return
    }
    const from: Keyframe = { translate: el.style.translate, opacity: el.style.opacity }
    el.style.removeProperty('translate')
    el.style.removeProperty('opacity')
    if (animationsEnabled()) el.animate([from, { translate: '0 0', opacity: 1 }], { duration: 180, easing: EASING })
  }
  const swipeHandlers = swipe
    ? {
        onPointerDown: (e: PointerEvent<HTMLLIElement>) => {
          if (e.button !== 0 || drag.current) return
          drag.current = { pointerId: e.pointerId, y0: e.clientY, t0: e.timeStamp, dy: 0, moving: false }
        },
        onPointerMove: (e: PointerEvent<HTMLLIElement>) => {
          const d = drag.current
          if (!d || d.pointerId !== e.pointerId) return
          d.dy = Math.max(0, e.clientY - d.y0)
          if (!d.moving) {
            if (d.dy < SWIPE_SLOP) return
            d.moving = true
            e.currentTarget.setPointerCapture(e.pointerId)
          }
          e.currentTarget.style.translate = `0 ${d.dy}px`
          e.currentTarget.style.opacity = String(Math.max(0.3, 1 - d.dy / 120))
        },
        onPointerUp: (e: PointerEvent<HTMLLIElement>) => endSwipe(e, false),
        onPointerCancel: (e: PointerEvent<HTMLLIElement>) => endSwipe(e, true),
      }
    : {}

  return (
    <li
      ref={ref}
      className={`toast notice-level-${item.level}`}
      role={item.level === 'error' ? 'alert' : undefined}
      {...swipeHandlers}
    >
      <IconImage name={LEVEL_ICONS[item.level]} size={20} className="notice-icon" />
      <div className="toast-main">
        <span className="toast-title">{t(text.title, params)}</span>
        {text.body && <span className="toast-body">{t(text.body, params)}</span>}
        {actionAvailable(action, ctx) && (
          <button type="button" className="notice-action toast-action" onClick={() => onAction(action)}>
            {t(actionLabel(action, item.job !== undefined))}
          </button>
        )}
      </div>
      <button
        type="button"
        className="notice-dismiss"
        aria-label={t('notifications.close')}
        title={t('notifications.close')}
        onClick={() => dismissToast(toast.key)}
      >
        <IconImage name="window-close-symbolic" size={16} />
      </button>
      {/* 남은 시간 막대. 이 애니메이션이 끝나면 토스트를 내린다(멈춤은 animation-play-state로 함께 멈춘다).
          애니메이션을 끈 설정에서는 막대만 숨기고 시간은 그대로 잰다. */}
      {duration !== null && (
        <span
          className="toast-timer"
          style={{ animationDuration: `${duration}ms` }}
          aria-hidden="true"
          onAnimationEnd={() => expireToast(toast.key)}
        />
      )}
    </li>
  )
}
