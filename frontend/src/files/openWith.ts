// 연결 프로그램: 파일을 어떤 형식의 보기로 열지 정한다. 확장자로 정한 기본 보기(kinds.ts의 previewKind) 위에
// 사용자가 확장자마다 정한 연결(설정의 연결 앱, openWithStore.ts)을 더하고, 메뉴에서 그때그때 다른 형식으로 열 수도
// 있다. 탐색기 목록·정보 패널·검색 결과가 모두 resolveKind로 정한다. DOM에 의존하지 않아 node 환경에서 테스트한다.
import type { ParseKeys } from 'i18next'
import type { OpenWithRule } from '../api/types.gen'
import type { ContextMenuAction, ContextMenuSubmenu } from '../shell/contextMenu'
import { PREVIEW_KINDS, PREVIEW_KIND_KEYS, type PreviewKind, extension, isPreviewKind, openableFile, previewKind } from './kinds'

type Item = Parameters<typeof previewKind>[0]

// ruleKey는 연결을 찾는 열쇠인 확장자다(소문자, 점 없음). 확장자 없는 파일은 빈 문자열이다.
export const ruleKey = (name: string) => extension(name)

// ruleFor는 확장자에 사용자가 정한 형식이다. 없거나 모르는 형식(다른 버전이 저장한 값)이면 null이다.
export function ruleFor(rules: readonly OpenWithRule[], ext: string): PreviewKind | null {
  const kind = rules.find((r) => r.ext === ext)?.viewer
  return isPreviewKind(kind) ? kind : null
}

// resolveKind는 항목을 두 번 누르거나 "미리보기"로 열 때의 형식이다. 사용자가 정한 연결이 먼저고, 없으면 기본
// 보기다. 열 수 없는 항목(폴더, 특수 파일, 이름이 UTF-8이 아님, 사라짐)은 null이다.
export function resolveKind(item: Item, rules: readonly OpenWithRule[]): PreviewKind | null {
  if (!openableFile(item)) return null
  return ruleFor(rules, ruleKey(item.name)) ?? previewKind(item)
}

// withRule은 ext의 연결을 kind로 바꾼 목록이다. kind가 null이면 연결을 지운다(기본 보기로 돌아간다). 순서는
// 그대로 두고 새 연결은 끝에 더한다.
export function withRule(rules: readonly OpenWithRule[], ext: string, kind: PreviewKind | null): OpenWithRule[] {
  const i = rules.findIndex((r) => r.ext === ext)
  if (kind === null) return i < 0 ? [...rules] : rules.filter((_, j) => j !== i)
  if (i < 0) return [...rules, { ext, viewer: kind }]
  return rules.map((r, j) => (j === i ? { ext, viewer: kind } : r))
}

// MAX_EXT_LENGTH는 연결할 확장자의 길이(UTF-8 바이트) 상한이다(api.MaxOpenWithExtBytes와 같다).
export const MAX_EXT_BYTES = 32

// parseExt는 사용자가 입력한 확장자를 열쇠로 바꾼다. 앞의 점 하나와 앞뒤 공백은 지우고 소문자로 바꾼다. 쓸 수 없는
// 값(빈 값, 점·경로 구분자·공백·제어 문자, 너무 김)이면 null이다. 확장자 없음은 입력으로 받지 않는다.
export function parseExt(input: string): string | null {
  const ext = input.trim().replace(/^\./, '').toLowerCase()
  if (ext === '' || /[./\\\s\p{Cc}]/u.test(ext)) return null
  if (new TextEncoder().encode(ext).length > MAX_EXT_BYTES) return null
  return ext
}

// openWithMenu는 파일 메뉴의 "연결 프로그램" 하위 메뉴다. 형식마다 그 형식으로 열고(지금 열 형식에 체크),
// onChoose가 있으면 끝에 "기본 연결 바꾸기…"를 둔다.
export function openWithMenu(current: PreviewKind | null, onOpen: (kind: PreviewKind) => void, onChoose?: () => void): ContextMenuSubmenu {
  const items: (ContextMenuAction | { kind: 'separator'; id: string })[] = PREVIEW_KINDS.map(
    (kind): ContextMenuAction => ({
      kind: 'action',
      id: `open-${kind}`,
      labelKey: PREVIEW_KIND_KEYS[kind],
      checked: kind === current,
      onSelect: () => onOpen(kind),
    }),
  )
  if (onChoose) {
    items.push({ kind: 'separator', id: 'sep' }, { kind: 'action', id: 'choose', labelKey: 'files.menu.openWithChoose', onSelect: onChoose })
  }
  return { kind: 'submenu', id: 'openWith', labelKey: 'files.menu.openWith', items }
}

type T = (key: ParseKeys, params?: Record<string, string>) => string

// extLabel은 목록에 보이는 확장자 이름이다(".log", "확장자 없는 파일").
export function extLabel(ext: string, t: T): string {
  return ext === '' ? t('settings.openWith.noExtension') : `.${ext}`
}

// targetLabel은 문장 속에서 그 확장자의 파일을 가리키는 말이다(".log 파일", "확장자 없는 파일").
export function targetLabel(ext: string, t: T): string {
  return ext === '' ? t('files.openWith.targetNone') : t('files.openWith.target', { ext: `.${ext}` })
}

