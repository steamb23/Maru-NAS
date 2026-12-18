// "기본 연결 바꾸기" 대화상자. 고른 항목의 확장자에 연결할 형식을 묻고 openWithStore에 저장한다. 결과는 저장했는지다
// (취소, 저장소를 불러오지 못함, 상한이면 false).
import { type DialogScope, openDialog } from '../shell/dialogs'
import { OpenWithBody, OpenWithTitle } from './OpenWithBody'
import { type PreviewKind, defaultKindOf } from './kinds'
import { ruleFor, ruleKey } from './openWith'
import { useOpenWithStore } from './openWithStore'

export async function chooseOpenWith(scope: DialogScope, name: string): Promise<boolean> {
  const ext = ruleKey(name)
  const store = useOpenWithStore.getState()
  if (store.status !== 'ready') return false
  const result = await openDialog<{ kind: PreviewKind | null }>(scope, {
    title: <OpenWithTitle ext={ext} />,
    render: (ctl) => (
      <OpenWithBody
        ext={ext}
        current={ruleFor(store.rules, ext)}
        fallback={defaultKindOf(name)}
        onDone={(kind) => ctl.close({ kind })}
        onCancel={ctl.cancel}
      />
    ),
  })
  if (!result) return false
  return useOpenWithStore.getState().set(ext, result.kind)
}
