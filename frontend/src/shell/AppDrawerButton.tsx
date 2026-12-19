// "모든 앱" 버튼. 데스크톱 작업표시줄(Taskbar)과 모바일 하단 바(MobileBar)가 함께 쓴다.
// 누르면 "모든 앱" 화면을 열고 닫는다. 터치로 열었으면 검색 상자에 포커스하지 않는다(가상 키보드가 격자를 가리지 않게).
import { type Ref, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { IconImage } from '../icons/IconImage'
import { APP_DRAWER_ID, useAppDrawerStore } from './appDrawerStore'

// "모든 앱" 버튼 아이콘 크기. 창 버튼과 구분되게 앱 아이콘보다 크게 그린다.
// 16px 격자의 symbolic 아이콘이라 2배인 32px에서 점이 정수 픽셀에 맞는다.
const LAUNCHER_ICON_SIZE = 32

export function AppDrawerButton({ ref }: { ref?: Ref<HTMLButtonElement> }) {
  const { t } = useTranslation()
  const drawerOpen = useAppDrawerStore((s) => s.open)
  // 누른 포인터 종류. click 이벤트에는 pointerType이 없어 pointerdown에서 받아 둔다.
  const pointer = useRef('')
  return (
    <button
      ref={ref}
      type="button"
      className="taskbar-launcher"
      aria-label={t('drawer.title')}
      title={t('drawer.title')}
      aria-haspopup="dialog"
      aria-expanded={drawerOpen}
      aria-controls={drawerOpen ? APP_DRAWER_ID : undefined}
      onPointerDown={(e) => {
        pointer.current = e.pointerType
      }}
      onClick={() => {
        const viaTouch = pointer.current === 'touch'
        pointer.current = ''
        useAppDrawerStore.getState().toggle(viaTouch)
      }}
    >
      <IconImage name="view-app-grid-symbolic" size={LAUNCHER_ICON_SIZE} />
    </button>
  )
}
