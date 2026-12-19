// 모바일 셸의 하단 바: "모든 앱" 버튼, 지금 창 알약, 알림, 프로필. 데스크톱 셸의 작업표시줄(Taskbar) 대신 그린다.
// 창 버튼이 없으므로 창이 몇 개든 바의 모양은 그대로다. 알약은 지금 창의 이름과 작업표시줄 순서의 위치를 보이고,
// 누르면 창 목록 메뉴를 연다(.claude/rules/frontend-shell.md의 "모바일 셸").
import { useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { IconImage } from '../icons/IconImage'
import type { SettingsPageId } from '../settings/pages'
import { getApp, isPackageApp } from '../windows/apps'
import { selectActiveId, useWindowStore } from '../windows/store'
import { type Translate, windowTitle } from '../windows/title'
import { AppDrawerButton } from './AppDrawerButton'
import { useContextMenuStore } from './contextMenuStore'
import { type MobileWindowActions, type PillState, pillState, showsPositionDots, windowListItems } from './mobileShell'
import { NotificationButton } from './NotificationButton'
import { ProfileMenu } from './ProfileMenu'

const { closeMany, minimize, restore } = useWindowStore.getState()

// 메뉴와 알약 사이 간격. 작업표시줄의 "더 보기" 메뉴(Taskbar.tsx의 MENU_GAP)와 맞춘다.
const MENU_GAP = 12
const ICON_SIZE = 24

// 창 목록 메뉴의 동작. 창은 하나씩만 보이므로 타일 그룹의 짝 창은 함께 앞으로 가져오지 않는다(restore).
// "바탕화면으로"는 열린 창을 모두 최소화한다. 앱을 열거나 창을 고르면 그 창이 복원되어 다시 보인다.
const listActions: MobileWindowActions = {
  show: (id) => restore(id),
  showDesktop: () => {
    for (const w of useWindowStore.getState().windows) if (!w.minimized) minimize(w.id)
  },
  closeMany: (ids) => closeMany(ids),
}

interface Props {
  inert: boolean
  onOpenSettings: (page: SettingsPageId) => void
}

export function MobileBar({ inert, onOpenSettings }: Props) {
  const { t } = useTranslation()
  const windows = useWindowStore((s) => s.windows)
  const activeId = useWindowStore(selectActiveId)
  const pillRef = useRef<HTMLButtonElement>(null)
  const state = pillState(windows, activeId)

  const openWindowList = (viaKeyboard: boolean) => {
    const r = pillRef.current?.getBoundingClientRect()
    if (!r) return
    const s = useWindowStore.getState()
    const items = windowListItems(t, s.windows, selectActiveId(s), listActions)
    useContextMenuStore.getState().openAt({ x: r.left, y: r.top - MENU_GAP }, items, viaKeyboard)
  }

  return (
    <div className="taskbar-dock" inert={inert}>
      <nav className="taskbar mobile-bar" aria-label={t('taskbar.label')}>
        <AppDrawerButton />
        <button
          ref={pillRef}
          type="button"
          className="mobile-pill"
          aria-haspopup="menu"
          aria-label={pillLabel(t, state)}
          disabled={state.count === 0}
          onClick={(e) => openWindowList(e.detail === 0)}
        >
          <PillContent state={state} />
        </button>
        <div className="taskbar-tray">
          <NotificationButton />
          <ProfileMenu onOpenSettings={onOpenSettings} />
        </div>
      </nav>
    </div>
  )
}

function pillLabel(t: Translate, state: PillState): string {
  if (state.kind === 'desktop') return t('mobileBar.desktopPill', { count: state.count })
  return t('mobileBar.windowPill', { title: windowTitle(t, state.win), index: state.index + 1, count: state.count })
}

// PillContent는 알약 안의 그림이다. 창이 보이면 앱 아이콘·제목·위치, 바탕화면이면 열린 창 수다.
function PillContent({ state }: { state: PillState }) {
  const { t } = useTranslation()
  if (state.kind === 'desktop') {
    return (
      <>
        <IconImage name="user-desktop-symbolic" size={20} />
        <span className="mobile-pill-title">
          {state.count === 0 ? t('mobileBar.noWindows') : t('mobileBar.windowCount', { count: state.count })}
        </span>
        {state.count > 0 && <IconImage name="go-up-symbolic" size={16} className="mobile-pill-chevron" />}
      </>
    )
  }
  const { win, index, count } = state
  return (
    <>
      <IconImage name={getApp(win.appId).icon} size={ICON_SIZE} app />
      <span className="mobile-pill-title">{windowTitle(t, win)}</span>
      {/* 애드온 패키지는 제목 표시줄 대신 여기에 배지를 붙인다(.claude/rules/addon-packages.md). */}
      {isPackageApp(win.appId) && <span className="mobile-pill-badge">{t('addonPackages.badge')}</span>}
      {showsPositionDots(count) ? (
        <span className="mobile-pill-dots" aria-hidden="true">
          {Array.from({ length: count }, (_, i) => (
            <i key={i} className={i === index ? 'current' : undefined} />
          ))}
        </span>
      ) : (
        count > 1 && (
          <span className="mobile-pill-position" aria-hidden="true">
            {t('mobileBar.position', { index: index + 1, count })}
          </span>
        )
      )}
      <IconImage name="go-up-symbolic" size={16} className="mobile-pill-chevron" />
    </>
  )
}
