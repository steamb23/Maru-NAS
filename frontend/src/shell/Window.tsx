import { type PointerEvent, memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { IconImage } from '../icons/IconImage'
import { AddonUnavailable } from '../addons/AddonUnavailable'
import { type UnavailableReason, appAccess, requiredPlugins, requiredTools, useCapabilitiesStore } from '../addons/capabilities'
import { usePageVisible } from '../addons/common/usePageVisible'
import { AddonFrame } from '../addonpkg/AddonFrame'
import { ADDON_VIEWS } from '../addons/registry'
import { type WindowAppId, getWindowApp, isAddonApp, isPackageApp, isShellApp } from '../windows/apps'
import { type Point, type Rect, type Size, clampPosition, restoreGrab } from '../windows/geometry'
import { type WindowState, selectActiveId, useWindowStore } from '../windows/store'
import { windowTitle } from '../windows/title'
import { type TileZone, layoutOf, tileRect, tileZoneAt } from '../windows/tiling'
import { DialogOutlet } from './DialogOutlet'
import { mobileWindowRect } from './mobileShell'
import { clearCardStyle } from './cardMotion'
import { useMobileOverviewStore } from './mobileOverviewStore'
import { useMobileShellStore } from './mobileShellStore'
import { PlaceholderWindow } from './PlaceholderWindow'
import { ResizeHandles } from './ResizeHandles'
import { SHELL_VIEWS } from './shellViews'
import { TilePreview } from './TilePreview'
import { TileResizeHandle } from './TileResizeHandle'
import { type WindowModalLayer, WindowModalContext, useModalHost } from './modalScope'
import { useContextMenuTrigger } from './useContextMenuTrigger'
import { useWindowAnimation } from './useWindowAnimation'
import { ViewBoundary } from './ViewBoundary'
import { titlebarMenuItems } from './windowMenu'

// ClosingWindow는 저장소에서 지워진(닫힌) 창의 마지막 상태와, 그때의 타일 그룹 비율이다.
export interface ClosingWindow {
  win: WindowState
  tileSplit: number
}

interface Props {
  id: string
  bounds: Size
  // 닫힌 창이면 마지막 상태. 닫기 애니메이션 동안 이 상태로 그린다.
  closingState?: ClosingWindow
  // 닫기 애니메이션이 끝나면 부른다. Desktop이 이때 창을 목록에서 뺀다.
  onClosed: (id: string) => void
}

interface Drag {
  pointerId: number
  // 포인터와 창 왼쪽 위 모서리 사이의 거리
  dx: number
  dy: number
  // 누른 지점. 여기서 임계 거리를 넘게 끌어야 드래그로 본다. 그 전에는 클릭·더블클릭이다.
  start: Point
  moved: boolean
  // 최대화·타일 창을 누른 경우 그 창의 위치·크기. 드래그가 시작되면 창을 떼어 내 원래 크기로
  // 되돌리고 일반 드래그로 이어 간다.
  fixedRect?: Rect
  // 지금 놓으면 들어갈 타일링 영역. 렌더링을 기다리지 않고 pointerup에서 바로 쓰려고 여기에도 둔다.
  zone: TileZone | null
  // 끄는 동안 요소 style에 직접 넣은 위치. 저장소에는 놓을 때 한 번만 반영한다.
  pos: Point | null
}

// 이 거리 이상 끌어야 드래그로 본다. 창을 화면 위쪽에 붙여 둔 채 클릭할 때 조금 흔들려도
// 최대화되지 않게 하고, 최대화·타일 창도 이 거리를 넘겨야 떼어 낸다.
const DRAG_THRESHOLD = 4

const { focus, close, closeMany, minimize, raiseGroup, restore, toggleMaximize, tile, detachAt, moveTo } =
  useWindowStore.getState()

// 버튼 위에서 시작한 포인터 동작은 드래그·더블클릭으로 다루지 않는다.
const fromButton = (e: { target: EventTarget }) => e.target instanceof Element && e.target.closest('button') !== null

// WindowBody는 창 내용이다. 창을 옮기거나 크기를 바꾸거나 앞으로 가져와 창 틀이 다시 그려져도
// 내용은 다시 그리지 않는다(항목이 많은 창에서 끌기가 버벅이지 않게).
const WindowBody = memo(function WindowBody({
  appId,
  windowId,
  notice,
  active,
}: {
  appId: WindowAppId
  windowId: string
  notice: UnavailableReason | null
  active: boolean
}) {
  const View = isAddonApp(appId) ? ADDON_VIEWS[appId].Window : isShellApp(appId) ? SHELL_VIEWS[appId] : null
  if (notice) return <AddonUnavailable reason={notice} plugins={requiredPlugins(appId)} tools={requiredTools(appId)} />
  // 애드온 패키지는 샌드박스 프레임으로 그린다(React.lazy를 쓰지 않는다. 실패를 기억해 다시 불러올 수 없다).
  if (isPackageApp(appId)) return <AddonFrame id={appId} view="window" active={active} windowId={windowId} />
  return View ? (
    <ViewBoundary>
      <View active={active} />
    </ViewBoundary>
  ) : (
    <PlaceholderWindow />
  )
})

export function Window({ id, bounds, closingState, onClosed }: Props) {
  const { t } = useTranslation()
  const stored = useWindowStore((s) => s.windows.find((w) => w.id === id))
  const win = stored ?? closingState?.win
  const closing = stored === undefined && closingState !== undefined
  const active = useWindowStore((s) => selectActiveId(s) === id)
  // 모바일 셸에서는 맨 앞 창(active) 하나만 꽉 차게 그리고 나머지는 숨긴다(.claude/rules/frontend-shell.md의 "모바일 셸").
  const mobile = useMobileShellStore((s) => s.mobile)
  // 모바일 셸의 개요가 열려 있거나 하단 바를 밀어 창을 바꾸는 중이면 최소화되거나 가려진 창도 그린다.
  // 자리는 개요(MobileOverview.tsx)와 빠른 전환(useQuickSwitch.ts)이 요소 style에 주고, 끝나면 여기서 지운다.
  const showAll = useMobileOverviewStore((s) => s.open || s.switching) && mobile
  // 타일 그룹의 비율은 타일 창만 구독한다. 다른 창은 비율이 바뀌어도 다시 그리지 않는다.
  // 닫힌 창은 닫을 때의 비율로 그린다(저장소에서 빠져 구독 결과가 null이 되므로).
  const storedSplit = useWindowStore((s) => (s.windows.find((w) => w.id === id)?.tile ? s.tileSplit : null))
  const tileSplit = closing ? closingState.tileSplit : storedSplit
  // capability가 바뀌어도 이 창의 안내 여부가 그대로면 다시 그리지 않는다.
  const notice = useCapabilitiesStore((s) => (win ? appAccess(s.caps, win.appId).notice : null))
  // 탭이 보이지 않으면 창 내용의 주기 요청도 멈춘다.
  const pageVisible = usePageVisible()
  const drag = useRef<Drag | null>(null)
  // 끄는 동안 놓으면 들어갈 타일링 영역. 가이드(TilePreview)를 그린다.
  const [zone, setZone] = useState<TileZone | null>(null)
  const sectionRef = useRef<HTMLElement>(null)
  // 개요·빠른 전환이 끝나면 창 요소에 준 자리(translate·scale·opacity)를 지운다. 가려진 창이 다시 숨는 같은 커밋에서 지운다.
  useLayoutEffect(() => {
    if (!showAll && sectionRef.current) clearCardStyle(sectionRef.current)
  }, [showAll])
  const handleClosed = useCallback(() => onClosed(id), [onClosed, id])
  // 창 범위 모달. 열려 있으면 창 본문만 막고 제목 표시줄·크기 조절은 그대로 둔다.
  const { setHost: setModalHost, layer: baseLayer, blocked } = useModalHost()
  const modalLayer = useMemo<WindowModalLayer>(() => ({ ...baseLayer, windowId: id }), [baseLayer, id])
  const dialogScope = useMemo(() => ({ kind: 'window', windowId: id }) as const, [id])
  const anim = useWindowAnimation(
    sectionRef,
    id,
    win?.minimized ?? false,
    win ? layoutOf(win) : 'free',
    closing,
    handleClosed,
  )
  // 제목 표시줄 우클릭 메뉴. 제목 표시줄 버튼 위에서는 열지 않는다(길게 누르면 버튼이 눌리지 않게).
  // 창을 끄는 중이면 열지 않는다(터치로 길게 누르는 사이 끌기가 시작된 경우 포함).
  const menu = useContextMenuTrigger({
    items: () => {
      const cur = useWindowStore.getState().windows.find((w) => w.id === id)
      if (!cur || drag.current?.moved) return []
      return titlebarMenuItems(cur, {
        closeMany,
        minimize,
        raiseGroup,
        restore,
        // 제목 표시줄 버튼처럼 바뀌기 전 위치에서 애니메이션한다.
        toggleMaximize: (target) => {
          anim.captureFrom()
          toggleMaximize(target)
        },
      })
    },
    accept: (e) => !fromButton(e),
  })

  if (!win) return null
  const app = getWindowApp(win.appId)
  const title = windowTitle(t, win)
  const pkg = isPackageApp(win.appId)
  const maximizeLabel = win.maximized ? t('window.restore') : t('window.maximize')
  const layout = layoutOf(win)

  // 포인터 처리기는 메뉴 처리기(길게 누르기)를 먼저 부른다.
  const onPointerDown = (e: PointerEvent<HTMLElement>) => {
    menu.handlers.onPointerDown(e)
    if (e.button !== 0 || fromButton(e)) return
    const start = { x: e.clientX, y: e.clientY }
    if (layout !== 'free') {
      // 최대화·타일 창은 화면에 그려진 위치를 잰다. 좌표는 데스크톱 영역 기준이다.
      const section = e.currentTarget.parentElement
      if (!section) return
      const fixedRect = { x: section.offsetLeft, y: section.offsetTop, width: section.offsetWidth, height: section.offsetHeight }
      drag.current = { pointerId: e.pointerId, dx: 0, dy: 0, start, moved: false, fixedRect, zone: null, pos: null }
    } else {
      drag.current = { pointerId: e.pointerId, dx: e.clientX - win.x, dy: e.clientY - win.y, start, moved: false, zone: null, pos: null }
    }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const onPointerMove = (e: PointerEvent<HTMLElement>) => {
    menu.handlers.onPointerMove(e)
    const d = drag.current
    if (!d || d.pointerId !== e.pointerId) return
    if (!d.moved) {
      // 길게 눌러 메뉴를 연 누름은 끌기로 이어 가지 않는다.
      if (menu.openedByPress()) return
      if (Math.hypot(e.clientX - d.start.x, e.clientY - d.start.y) < DRAG_THRESHOLD) return
      d.moved = true
    }
    if (d.fixedRect) {
      // 잡은 지점이 떼어 낸 창에서도 같은 비율 위치에 오게 놓고, 이후로는 일반 드래그로 옮긴다.
      const offset = restoreGrab(d.start, d.fixedRect, win)
      d.dx = offset.x
      d.dy = offset.y
      d.fixedRect = undefined
      // 최대화·타일 창에서 포인터 쪽으로 줄어드는 애니메이션. 애니메이션은 창 위치에 얹히는 상대 이동이라
      // 이어지는 드래그로 창이 움직여도 함께 따라가고, 잡은 지점은 포인터 아래에 남는다.
      anim.captureFrom()
      // 떼어 내기는 크기·레이아웃이 바뀌므로 저장소로 반영해 다시 그린다.
      detachAt(id, e.clientX - d.dx, e.clientY - d.dy, bounds)
    } else {
      // 끄는 동안에는 저장소를 바꾸지 않고 요소 style만 바꾼다. 저장소를 바꾸면 창 내용까지 매번 다시 그려진다.
      // 크기는 저장소에서 읽는다. 떼어 낸 직후에는 이 렌더의 win이 아직 떼어 내기 전 크기다.
      const cur = useWindowStore.getState().windows.find((w) => w.id === id)
      const el = sectionRef.current
      if (cur && el) {
        const pos = clampPosition({ ...cur, x: e.clientX - d.dx, y: e.clientY - d.dy }, bounds)
        el.style.left = `${pos.x}px`
        el.style.top = `${pos.y}px`
        d.pos = pos
      }
    }
    // 영역은 창이 아니라 포인터 위치로 정한다. 창 위치는 clampPosition으로 제한되지만 포인터는 가장자리까지 간다.
    d.zone = tileZoneAt({ x: e.clientX, y: e.clientY }, bounds)
    setZone(d.zone)
  }
  // endDrag는 끄는 동안 style로만 옮긴 위치를 저장소에 반영한다. style은 지우지 않는다.
  // 저장소 값이 같아지므로 React가 그리는 style과 어긋나지 않는다.
  const endDrag = (d: Drag) => {
    drag.current = null
    setZone(null)
    if (d.pos) moveTo(id, d.pos.x, d.pos.y, bounds)
  }
  // 놓았을 때 타일링 영역 안이면 그 자리에 배치한다.
  const onPointerUp = (e: PointerEvent<HTMLElement>) => {
    menu.handlers.onPointerUp(e)
    const d = drag.current
    if (!d || d.pointerId !== e.pointerId) return
    endDrag(d)
    if (d.zone) {
      anim.captureFrom()
      tile(id, d.zone)
    }
  }
  // 취소되면 배치하지 않고 옮긴 위치만 반영한다. pointerup 뒤에 오는 lostpointercapture는 이미 끝난 드래그라 무시된다.
  const cancelDrag = (e: PointerEvent<HTMLElement>) => {
    menu.handlers.onPointerCancel(e)
    const d = drag.current
    if (d?.pointerId !== e.pointerId) return
    endDrag(d)
  }
  // 최대화를 바꾸기 직전 위치를 남겨 애니메이션이 그 위치에서 시작되게 한다.
  const onToggleMaximize = () => {
    anim.captureFrom()
    toggleMaximize(id)
  }

  const classes = [
    'window',
    active && 'active',
    win.maximized && 'maximized',
    win.tile && 'tiled',
    anim.minimizing && 'minimizing',
    closing && 'closing',
  ]
    .filter(Boolean)
    .join(' ')
  // 최소화한 창은 언마운트하지 않고 숨긴다. 창 내용의 상태가 유지된다. 최소화 애니메이션이 끝난 뒤에 숨긴다.
  // 최대화·타일 창의 위치·크기는 tileRect가 데스크톱 영역 크기에서 계산한다(가이드와 같은 계산).
  // 모바일 셸에서는 저장소의 배치와 관계없이 최대화 창의 자리에 그린다(저장소는 바꾸지 않는다).
  const rect = mobile ? mobileWindowRect(bounds) : layout === 'free' ? win : tileRect(layout, tileSplit ?? 0, bounds)
  const style = { zIndex: win.z, left: rect.x, top: rect.y, width: rect.width, height: rect.height }
  // 모바일 셸에서 맨 앞이 아닌 창은 숨긴다. 닫기·최소화 애니메이션 중인 창은 끝날 때까지 보인다.
  const coveredOnMobile = mobile && !active && !closing && !anim.minimizing

  return (
    <>
      {zone && <TilePreview key={zone} id={id} zone={zone} bounds={bounds} zIndex={win.z} />}
      <section
        ref={sectionRef}
        className={classes}
        style={style}
        hidden={showAll ? false : anim.hidden || coveredOnMobile}
        data-window={id}
        aria-label={pkg ? `${title} (${t('addonPackages.badge')})` : title}
        aria-hidden={closing || undefined}
        onPointerDownCapture={() => focus(id)}
      >
        {/* 모바일 셸에는 제목 표시줄이 없다. 지금 창의 이름과 전환은 하단 바(MobileBar)가 맡는다.
            조건부로 빼도 뒤의 창 본문은 같은 자리에 남아 다시 마운트되지 않는다. */}
        {!mobile && (
          <header
            className="titlebar"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={cancelDrag}
            onLostPointerCapture={cancelDrag}
            onContextMenu={menu.handlers.onContextMenu}
            onDoubleClick={(e) => {
              if (!fromButton(e)) onToggleMaximize()
            }}
          >
            <IconImage name={app.icon} size={20} app />
            <h2 className={pkg ? 'titlebar-title with-badge' : 'titlebar-title'}>{title}</h2>
            {/* 애드온 패키지는 이름을 스스로 정하므로(내장 앱 이름일 수도 있다) 배지로 구분한다. */}
            {pkg && <span className="titlebar-badge">{t('addonPackages.badge')}</span>}
            <div className="titlebar-buttons">
              <button type="button" className="win-btn" aria-label={t('window.minimize')}
                title={t('window.minimize')}
                onClick={() => minimize(id)}>
                <IconImage name="window-minimize-symbolic" size={16} />
              </button>
              <button
                type="button"
                className="win-btn"
                aria-label={maximizeLabel}
                title={maximizeLabel}
                onClick={onToggleMaximize}
              >
                <IconImage name={win.maximized ? 'window-restore-symbolic' : 'window-maximize-symbolic'} size={16} />
              </button>
              <button type="button" className="win-btn close" aria-label={t('window.close')}
                title={t('window.close')}
                onClick={() => close(id)}>
                <IconImage name="window-close-symbolic" size={16} />
              </button>
            </div>
          </header>
        )}
        <WindowModalContext value={modalLayer}>
          <div className="window-body" inert={blocked}>
            <WindowBody
              appId={win.appId}
              windowId={id}
              notice={notice}
              active={!win.minimized && !closing && pageVisible && !coveredOnMobile}
            />
          </div>
          <div className="modal-host modal-host-window" ref={setModalHost} />
          <DialogOutlet scope={dialogScope} />
        </WindowModalContext>
        {!mobile && layout === 'free' && <ResizeHandles id={id} rect={win} bounds={bounds} minSize={app.minSize} />}
        {!mobile && win.tile && <TileResizeHandle side={win.tile} bounds={bounds} />}
      </section>
    </>
  )
}
