// compose 파일·환경 변수 파일 편집기(CodeMirror 6). 쓰는 화면이 React.lazy로 불러와 CodeMirror가 지연 청크에만
// 실리게 한다. 색은 CSS 클래스(container-manager.css의 .cme-*)로 주어 밝은·어두운 화면을 따른다.
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { yaml } from '@codemirror/lang-yaml'
import {
  HighlightStyle,
  StreamLanguage,
  type StreamParser,
  bracketMatching,
  indentUnit,
  syntaxHighlighting,
} from '@codemirror/language'
import { highlightSelectionMatches, openSearchPanel, searchKeymap } from '@codemirror/search'
import { Compartment, EditorState, type Extension, RangeSetBuilder, StateEffect, StateField } from '@codemirror/state'
import {
  Decoration,
  type DecorationSet,
  EditorView,
  MatchDecorator,
  ViewPlugin,
  type ViewUpdate,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
} from '@codemirror/view'
import { tags } from '@lezer/highlight'
import { type Ref, useEffect, useImperativeHandle, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'

export type EditorLanguage = 'yaml' | 'env'

export interface CodeEditorHandle {
  focus: () => void
  // openSearch는 찾기 막대를 연다(Ctrl+F와 같다).
  openSearch: () => void
  // gotoLine은 그 줄로 커서를 옮기고 보이게 한다.
  gotoLine: (line: number) => void
}

interface Props {
  value: string
  onChange: (value: string) => void
  language: EditorLanguage
  ariaLabel: string
  // errorLine은 저장 거절 문구가 가리킨 줄이다(1부터). 그 줄 바탕을 칠한다.
  errorLine?: number | null
  // onCursor는 커서가 옮겨질 때 줄과 칸(1부터)을 알린다.
  onCursor?: (line: number, column: number) => void
  handle?: Ref<CodeEditorHandle>
}

// 구문 강조. 색은 클래스로만 주고 CSS가 정한다.
const highlight = HighlightStyle.define([
  { tag: [tags.propertyName, tags.definition(tags.propertyName)], class: 'cme-key' },
  { tag: [tags.string, tags.special(tags.string)], class: 'cme-str' },
  { tag: [tags.number, tags.bool, tags.null], class: 'cme-num' },
  { tag: [tags.comment, tags.lineComment], class: 'cme-com' },
  { tag: [tags.meta, tags.keyword, tags.labelName], class: 'cme-meta' },
  { tag: [tags.variableName, tags.special(tags.variableName)], class: 'cme-var' },
])

// envParser는 환경 변수 파일(KEY=값, # 주석)의 강조다. 값 안의 ${VAR}는 변수로 칠한다.
const envParser: StreamParser<{ value: boolean }> = {
  name: 'env',
  startState: () => ({ value: false }),
  token(stream, state) {
    if (stream.sol()) state.value = false
    if (!state.value) {
      if (stream.eatSpace()) return null
      if (stream.peek() === '#') {
        stream.skipToEnd()
        return 'comment'
      }
      if (stream.match(/^(?:export\s+)?[A-Za-z_][A-Za-z0-9_.-]*/)) return 'propertyName'
      if (stream.eat('=')) {
        state.value = true
        return null
      }
      stream.next()
      return null
    }
    if (stream.match(/^\$\{[^}\n]*\}/) || stream.match(/^\$[A-Za-z_][A-Za-z0-9_]*/)) return 'variableName'
    if (stream.match(/^"(?:[^"\\]|\\.)*"?/) || stream.match(/^'[^']*'?/)) return 'string'
    stream.next()
    return 'string'
  },
  languageData: { commentTokens: { line: '#' } },
}

const envLanguage = StreamLanguage.define(envParser)

// 자리 표시자: OMV가 저장할 때 바꾸는 값(CHANGE_TO_COMPOSE_*, ${{ … }})과 compose 변수(${VAR})를 따로 칠한다.
const placeholderMatcher = new MatchDecorator({
  regexp: /CHANGE_TO_COMPOSE_(?:DATA_PATH|NAME)|\$\{\{[^}\n]*\}\}|\$\{[A-Za-z_][^}\n]*\}/g,
  decoration: (m) => Decoration.mark({ class: m[0].startsWith('${') && !m[0].startsWith('${{') ? 'cme-var' : 'cme-ph' }),
})

const placeholders = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.decorations = placeholderMatcher.createDeco(view)
    }
    update(u: ViewUpdate) {
      this.decorations = placeholderMatcher.updateDeco(u, this.decorations)
    }
  },
  { decorations: (v) => v.decorations },
)

// 탭 문자 표시. 편집기는 탭 키로 공백을 넣지만 붙여 넣은 탭은 YAML에서 오류가 되므로 보이게 한다.
const tabMatcher = new MatchDecorator({
  regexp: /\t+/g,
  decoration: () => Decoration.mark({ class: 'cme-tab' }),
})

const tabs = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.decorations = tabMatcher.createDeco(view)
    }
    update(u: ViewUpdate) {
      this.decorations = tabMatcher.updateDeco(u, this.decorations)
    }
  },
  { decorations: (v) => v.decorations },
)

// 오류 줄 표시. setErrorLine 효과로 바꾼다(0이면 없음).
const setErrorLine = StateEffect.define<number>()
const errorLineField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    let next = deco.map(tr.changes)
    for (const e of tr.effects) {
      if (!e.is(setErrorLine)) continue
      const builder = new RangeSetBuilder<Decoration>()
      if (e.value >= 1 && e.value <= tr.state.doc.lines) {
        builder.add(tr.state.doc.line(e.value).from, tr.state.doc.line(e.value).from, Decoration.line({ class: 'cme-errline' }))
      }
      next = builder.finish()
    }
    return next
  },
  provide: (f) => EditorView.decorations.from(f),
})

// PHRASES는 CodeMirror가 그리는 문구(찾기 막대, 화면 읽기 안내)와 그 번역 키다. "$"는 CodeMirror가 수로 바꾼다.
const PHRASES = {
  Find: 'containerManager.editor.cm.find',
  Replace: 'containerManager.editor.cm.replaceField',
  next: 'containerManager.editor.cm.next',
  previous: 'containerManager.editor.cm.previous',
  all: 'containerManager.editor.cm.all',
  'match case': 'containerManager.editor.cm.matchCase',
  regexp: 'containerManager.editor.cm.regexp',
  'by word': 'containerManager.editor.cm.byWord',
  replace: 'containerManager.editor.cm.replace',
  'replace all': 'containerManager.editor.cm.replaceAll',
  close: 'containerManager.editor.cm.close',
  'current match': 'containerManager.editor.cm.currentMatch',
  'on line': 'containerManager.editor.cm.onLine',
  'replaced $ matches': 'containerManager.editor.cm.replacedMatches',
  'replaced match on line $': 'containerManager.editor.cm.replacedOnLine',
  'Go to line': 'containerManager.editor.cm.gotoLine',
  go: 'containerManager.editor.cm.go',
  'Control character': 'containerManager.editor.cm.controlChar',
  'Selection deleted': 'containerManager.editor.cm.selectionDeleted',
} as const

function languageExtension(language: EditorLanguage): Extension {
  return language === 'yaml' ? yaml() : envLanguage
}

export function CodeEditor({ value, onChange, language, ariaLabel, errorLine, onCursor, handle }: Props) {
  const { t } = useTranslation()
  const phrases = useMemo(
    () => Object.fromEntries(Object.entries(PHRASES).map(([k, key]) => [k, t(key)])),
    [t],
  )
  const hostRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const langRef = useRef(new Compartment())
  const labelRef = useRef(new Compartment())
  const phrasesRef = useRef(new Compartment())
  // 편집기는 처음 한 번 만든다. 만들 때의 값·언어·이름은 여기서 읽고, 바뀐 값은 아래 효과들이 넣는다.
  const initialRef = useRef({ value, language, ariaLabel, phrases })
  // 콜백은 최신 값을 쓴다.
  const onChangeRef = useRef(onChange)
  const onCursorRef = useRef(onCursor)
  useEffect(() => {
    onChangeRef.current = onChange
    onCursorRef.current = onCursor
  })

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const init = initialRef.current
    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: init.value,
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightSpecialChars(),
          history(),
          drawSelection(),
          highlightActiveLine(),
          bracketMatching(),
          highlightSelectionMatches(),
          EditorState.tabSize.of(2),
          indentUnit.of('  '),
          keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
          syntaxHighlighting(highlight),
          placeholders,
          tabs,
          errorLineField,
          langRef.current.of(languageExtension(init.language)),
          labelRef.current.of(EditorView.contentAttributes.of({ 'aria-label': init.ariaLabel })),
          phrasesRef.current.of(EditorState.phrases.of(init.phrases)),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) onChangeRef.current(u.state.doc.toString())
            if (u.docChanged || u.selectionSet) {
              const head = u.state.selection.main.head
              const line = u.state.doc.lineAt(head)
              onCursorRef.current?.(line.number, head - line.from + 1)
            }
          }),
        ],
      }),
    })
    viewRef.current = view
    return () => {
      view.destroy()
      viewRef.current = null
    }
  }, [])

  // 바깥에서 바뀐 값(불러오기, 되돌리기)을 넣는다. 편집으로 바뀐 값은 이미 같으므로 건너뛴다.
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const cur = view.state.doc.toString()
    if (cur !== value) view.dispatch({ changes: { from: 0, to: cur.length, insert: value } })
  }, [value])

  useEffect(() => {
    viewRef.current?.dispatch({ effects: langRef.current.reconfigure(languageExtension(language)) })
  }, [language])

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: labelRef.current.reconfigure(EditorView.contentAttributes.of({ 'aria-label': ariaLabel })),
    })
  }, [ariaLabel])

  useEffect(() => {
    viewRef.current?.dispatch({ effects: phrasesRef.current.reconfigure(EditorState.phrases.of(phrases)) })
  }, [phrases])

  useEffect(() => {
    viewRef.current?.dispatch({ effects: setErrorLine.of(errorLine ?? 0) })
  }, [errorLine, value])

  useImperativeHandle(handle, () => ({
    focus: () => viewRef.current?.focus(),
    openSearch: () => {
      const view = viewRef.current
      if (view) openSearchPanel(view)
    },
    gotoLine: (n: number) => {
      const view = viewRef.current
      if (!view || n < 1 || n > view.state.doc.lines) return
      const line = view.state.doc.line(n)
      view.dispatch({ selection: { anchor: line.from }, effects: EditorView.scrollIntoView(line.from, { y: 'center' }) })
      view.focus()
    },
  }))

  return <div ref={hostRef} className="cme selectable" />
}
