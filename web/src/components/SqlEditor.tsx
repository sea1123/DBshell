import { useEffect, useRef } from 'react'
import { EditorState } from '@codemirror/state'
import {
  EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter,
  drawSelection, dropCursor, placeholder,
} from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab, toggleComment } from '@codemirror/commands'
import { bracketMatching, indentOnInput, syntaxHighlighting, defaultHighlightStyle } from '@codemirror/language'
import {
  autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap,
} from '@codemirror/autocomplete'
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search'
import { sql, MySQL, MariaSQL, PostgreSQL, MSSQL, PLSQL, SQLite, keywordCompletionSource, schemaCompletionSource } from '@codemirror/lang-sql'
import type { SQLNamespace } from '@codemirror/lang-sql'
import type { DriverId } from '../types'
import { statementRangeAt } from '../sql-statements'

interface Props {
  value: string
  driver: DriverId
  schema?: SQLNamespace
  placeholderText?: string
  onChange: (value: string) => void
  /** 执行：传入选中文本（无选中则传全文） */
  onRun: (sql: string) => void
  /** 把「当前要执行的内容」暴露给外部按钮，保证按钮和 Ctrl+Enter 行为一致 */
  runHandleRef?: React.MutableRefObject<(() => void) | null>
  /** 取当前选中文本（无选中返回空串），给「分析」按钮用 */
  selectionRef?: React.MutableRefObject<(() => string) | null>
}

export function SqlEditor({ value, driver, schema, placeholderText, onChange, onRun, runHandleRef, selectionRef }: Props) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const viewRef = useRef<EditorView | null>(null)
  const schemaRef = useRef<SQLNamespace | undefined>(schema)
  const onChangeRef = useRef(onChange)
  const onRunRef = useRef(onRun)

  schemaRef.current = schema
  onChangeRef.current = onChange
  onRunRef.current = onRun

  // 补全源：每次触发时才读取最新的 schema，避免重复重建编辑器
  const schemaSourceRef = useRef<{ schema?: SQLNamespace; source?: (ctx: any) => any }>({})

  useEffect(() => {
    const dialect =
      driver === 'postgres'
        ? PostgreSQL
        : driver === 'mssql'
          ? MSSQL
          : driver === 'sqlite'
            ? SQLite
            : driver === 'oracle' || driver === 'dameng'
              ? PLSQL
              : driver === 'mariadb'
                ? MariaSQL
                : MySQL
    const completionCache = schemaSourceRef.current
    /** 把当前选区写回 DOM，方便自动化测试和排查；不影响编辑器行为 */
    const syncSelectionMeta = (view: EditorView) => {
      const host = hostRef.current
      if (!host) return
      const { from, to, empty } = view.state.selection.main
      host.dataset.selectionFrom = String(from)
      host.dataset.selectionTo = String(to)
      host.dataset.selectionEmpty = empty ? 'true' : 'false'
      host.dataset.selectionText = empty ? '' : view.state.sliceDoc(from, to).slice(0, 4000)
    }
    /** 鼠标点进一条语句时默认选中整条；再点一次同一语句则回到普通光标，方便编辑 */
    let priorSelection: { from: number; to: number } | null = null
    /** 当前要执行的 SQL：有选区就执行选区，否则执行整段（和原来的行为一致） */
    const runCurrent = (currentView: EditorView) => {
      const { from, to, empty } = currentView.state.selection.main
      onRunRef.current(empty ? currentView.state.doc.toString() : currentView.state.sliceDoc(from, to))
    }

    const dynamicSchemaSource = (context: any) => {
      const current = schemaRef.current
      if (!current) return null
      if (completionCache.schema !== current || !completionCache.source) {
        completionCache.schema = current
        completionCache.source = schemaCompletionSource({ schema: current, dialect })
      }
      return completionCache.source!(context)
    }

    const state = EditorState.create({
      doc: value,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        drawSelection(),
        dropCursor(),
        history(),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        EditorState.allowMultipleSelections.of(true),
        syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
        sql({ dialect, upperCaseKeywords: true }),
        autocompletion({ override: [dynamicSchemaSource, keywordCompletionSource(dialect, true)], activateOnTyping: true }),
        EditorView.lineWrapping,
        placeholder(placeholderText || '在这里输入 SQL，Ctrl+Enter 执行（鼠标点进一条语句会选中整条，只执行这条）'),
        EditorView.domEventHandlers({
          mousedown(event, view) {
            if (event.button !== 0) return false
            const { from, to } = view.state.selection.main
            priorSelection = { from, to }
            return false
          },
          mouseup(event, view) {
            if (event.button !== 0 || event.detail > 1) return false
            const selection = view.state.selection.main
            // 拖选出一段文字时保持用户的选择
            if (!selection.empty) return false
            const range = statementRangeAt(view.state.doc.toString(), selection.head, driver)
            if (!range) return false
            const alreadySelected =
              priorSelection && priorSelection.from === range.from && priorSelection.to === range.to
            // 第二次点进同一条已经选中的语句：保留普通光标，允许编辑
            if (alreadySelected) return false
            view.dispatch({ selection: { anchor: range.from, head: range.to } })
            return false
          },
        }),
        keymap.of([
          {
            key: 'Mod-Enter',
            run: (view) => {
              runCurrent(view)
              return true
            },
          },
          {
            key: 'Mod-/',
            run: toggleComment,
          },
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...searchKeymap,
          ...historyKeymap,
          ...completionKeymap,
          indentWithTab,
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) onChangeRef.current(update.state.doc.toString())
          syncSelectionMeta(update.view)
        }),
        EditorView.theme({
          '&': { height: '100%' },
          '.cm-scroller': { overflow: 'auto' },
          '.cm-tooltip-autocomplete': { fontFamily: 'var(--mono)', fontSize: '12px' },
        }),
      ],
    })

    const view = new EditorView({ state, parent: hostRef.current! })
    viewRef.current = view
    syncSelectionMeta(view)

    // 让工具栏的「运行」按钮走和 Ctrl+Enter 完全相同的取文本逻辑
    if (runHandleRef) {
      runHandleRef.current = () => runCurrent(view)
    }
    if (selectionRef) {
      selectionRef.current = () => {
        const { from, to, empty } = view.state.selection.main
        return empty ? '' : view.state.sliceDoc(from, to)
      }
    }

    return () => {
      view.destroy()
      viewRef.current = null
      if (runHandleRef) runHandleRef.current = null
    if (selectionRef) selectionRef.current = null
    }
  }, [driver])

  // 外部改内容（切换标签、从侧栏插入 SQL）时同步进编辑器
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const current = view.state.doc.toString()
    if (current !== value) {
      view.dispatch({ changes: { from: 0, to: current.length, insert: value } })
    }
  }, [value])

  return <div className="editor-host" ref={hostRef} />
}
