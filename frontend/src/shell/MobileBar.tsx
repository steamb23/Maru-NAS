// 모바일 셸의 하단 바: "모든 앱" 버튼, 지금 창 알약, 알림, 프로필. 데스크톱 셸의 작업표시줄(Taskbar) 대신 그린다.
// 창 버튼이 없으므로 창이 몇 개든 바의 모양은 그대로다. 알약은 지금 창의 이름과 작업표시줄 순서의 위치를 보이고,
// 누르면 카드 개요(MobileOverview)를 연다. 개요가 열린 동안 알약은 "바탕화면"이 되어 바탕화면으로 가는 길이 된다.
// 알약을 좌우로 밀면 이전·다음 창으로 바꾸고(useQuickSwitch), 길게 누르면 지금 창의 메뉴를 연다
// (.claude/rules/frontend-shell.md의 "모바일 셸").
import { useTranslation } from 'react-i18next'
import { IconImage } from '../icons/IconImage'
import type { SettingsPageId } from '../settings/pages'
import { type WindowAppId, getApp, isPackageApp } from '../windows/apps'
import type { Size } from '../windows/geometry'
import { selectActiveId, useWindowStore } from '../windows/store'
import { type Translate, windowTitle } from '../windows/title'
import { AppDrawerButton } from './AppDrawerButton'
import { exitOverview, useMobileOverviewStore } from './mobileOverviewStore'
import { type MobileWindowMenuActions, type PillState, pillState, showsPositionDots, windowMenuItems } from './mobileShell'
import { NotificationButton } from './NotificationButton'
import { useMobileShellStore } from './mobileShellStore'
import { ProfileMenu } from './ProfileMenu'
import { mergeHandlers, useContextMenuTrigger } from './useContextMenuTrigger'
import { useQuickSwitch } from './useQuickSwitch'

const ICON_SIZE = 24

const { closeMany, minimize } = useWindowStore.getState()

interface Props {
  // 데스크톱 영역 크기. 빠른 전환에서 창을 놓을 자리를 계산한다.
  bounds: Size
  inert: boolean
  onOpenSettings: (page: SettingsPageId) => void
  // 같은 앱의 새 창을 연다(창 메뉴의 "새 창"). 데스크톱 크기는 Desktop이 안다.
  onNewWindow: (appId: WindowAppId) => void
}

export function MobileBar({ bounds, inert, onOpenSettings, onNewWindow }: Props) {
  const { t } = useTranslation()
  const windows = useWindowStore((s) => s.windows)
  const activeId = useWindowStore(selectActiveId)
  const overview = useMobileOverviewStore((s) => s.open) && windows.length > 0
  const state = pillState(windows, activeId)
  // 알약을 길게 누르거나 우클릭하면 지금 창의 메뉴. "바탕화면으로"는 열린 창을 모두 최소화한다.
  const menuActions: MobileWindowMenuActions = {
    newWindow: onNewWindow,
    showDesktop: () => {
      for (const w of useWindowStore.getState().windows) if (!w.minimized) minimize(w.id)
    },
    close: (id) => closeMany([id]),
  }
  const menu = useContextMenuTrigger({
    items: () => {
      const s = useWindowStore.getState()
      const active = selectActiveId(s)
      return windowMenuItems(s.windows.find((w) => w.id === active), menuActions)
    },
  })
  // 가로 화면의 레일에서는 알약이 정사각형 버튼이라 밀어서 바꾸지 않는다(개요로 바꾼다).
  const landscape = useMobileShellStore((s) => s.landscape)
  const quick = useQuickSwitch(bounds, menu.cancelLongPress, !landscape)
  const pillHandlers = mergeHandlers(menu.handlers, quick.handlers)

  return (
    <div className="taskbar-dock" inert={inert}>
      <nav className="taskbar mobile-bar" aria-label={t('taskbar.label')}>
        <AppDrawerButton />
        {overview ? (
          // 개요가 열린 동안: 모든 창을 최소화하고 바탕화면으로 간다.
          <button type="button" className="mobile-pill" onClick={() => exitOverview({ kind: 'desktop' })}>
            <IconImage name="user-desktop-symbolic" size={20} />
            <span className="mobile-pill-title">{t('mobileBar.showDesktop')}</span>
          </button>
        ) : (
          <button
            type="button"
            className="mobile-pill"
            aria-haspopup="dialog"
            aria-label={pillLabel(t, state)}
            disabled={state.count === 0}
            {...pillHandlers}
            onClick={() => {
              // 길게 눌러 메뉴를 열었거나 밀어서 창을 바꾼 누름은 개요를 열지 않는다.
              if (!menu.openedByPress() && !quick.switched()) useMobileOverviewStore.getState().show()
            }}
          >
            <PillContent state={state} />
          </button>
        )}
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
        {state.count > 0 && <PillCount count={state.count} />}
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
      {count > 1 && <PillCount count={count} />}
    </>
  )
}

// 가로 화면의 레일에서만 보이는(MobileBar.css) 창 수 배지. 알약의 접근성 이름이 창 수를 말하므로 읽지 않는다.
function PillCount({ count }: { count: number }) {
  return (
    <span className="mobile-pill-count" aria-hidden="true">
      {count}
    </span>
  )
}
