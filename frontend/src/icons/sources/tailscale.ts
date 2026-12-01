// Tailscale 공식 아이콘(vendor/icons/tailscale, BSD-3-Clause). Tailscale 자신을 가리킬 때만 쓴다(Tailscale 앱).
// 파일은 원본 그대로 두고 색을 바꾸거나 단색으로 그리지 않는다(브랜드 가이드). 크기만 그릴 때 테마에 맞춘다(inset).
import tailscale from '@vendor-icons/tailscale/tailscale.svg?url'
import type { Icon } from '../types'

// 아이콘은 캔버스를 꽉 채운 둥근 사각형(반지름 1/4)이다. Colloid 앱 아이콘은 64칸 중 가운데 56칸이므로 같은 크기로
// 보이게 4/64씩 여백을 둔다. 모서리는 이미 둥글어 appRadius를 두지 않는다.
export const TAILSCALE_ICONS = {
  tailscale: { url: tailscale, kind: 'color', inset: 4 / 64 },
} as const satisfies Record<string, Icon>
