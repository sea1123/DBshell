import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type {
  Connection,
  ToolKind,
  DriverMeta, PendingEdit, PendingInsertRow, PendingRowChanges, QueryTab, StatementResult, TableInfo, ColumnInfo,
} from './types'
import type { SQLNamespace } from '@codemirror/lang-sql'
import { api, ApiError, buildPreviewSql } from './api'
import { Sidebar } from './components/Sidebar'
import type { DbLoadState } from './components/Sidebar'
import { SqlEditor } from './components/SqlEditor'
import { ResultPane } from './components/ResultPane'
import { TableFilterInput } from './components/TableFilterInput'
import { StructurePanel } from './components/StructurePanel'
import { IndexDesigner } from './components/IndexDesigner'
import { TableDesigner } from './components/TableDesigner'
import { CopyTableDialog } from './components/CopyTableDialog'
import { DatabaseDialog } from './components/DatabaseDialog'
import { ImportDatabaseDialog } from './components/ImportDatabaseDialog'
import { ExportDatabaseDialog } from './components/ExportDatabaseDialog'
import { UserManager } from './components/UserManager'
import { HistoryPanel } from './panels/HistoryPanel'
import { AuditPanel } from './panels/AuditPanel'
import { DiagnosePanel } from './panels/DiagnosePanel'
import { AnalyzeDialog } from './panels/AnalyzeDialog'
import { SettingsDialog } from './components/SettingsDialog'
import { AboutDialog } from './components/AboutDialog'
import { UpdateDialog } from './components/UpdateDialog'
import { desktopUpdates } from './desktop-updates'
import type { UpdateState } from './desktop-updates'
import { ExportDialog } from './components/ExportDialog'
import { ImportDialog } from './components/ImportDialog'
import { ConvertDialog } from './components/ConvertDialog'
import { ConnectionDialog } from './components/ConnectionDialog'
import { SaveQueryDialog, SavedQueriesDialog } from './components/SavedQueriesDialogs'
import { Modal } from './components/Modal'
import { Menu } from './components/Menu'
import { Icon } from './components/Icon'
import { useToast } from './components/Toast'

const LS_KEY = 'dbshell.ui.v2'

interface PersistedUi {
  sidebarWidth?: number
  editorHeight?: number
}

function loadUi(): PersistedUi {
  try {
    return JSON.parse(localStorage.getItem(LS_KEY) || '{}') as PersistedUi
  } catch {
    return {}
  }
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}

/**
 * 新建标签时的默认 schema / 数据库。
 *
 * Oracle 连接的 `database` 字段是「服务名 / SID」（FREEPDB1、ORCL），不是 schema；
 * 如果把它当 schema 传给驱动，执行 `ALTER SESSION SET CURRENT_SCHEMA = "FREEPDB1"`
 * 会报 ORA-01435（用户不存在）。所以 Oracle 默认用登录用户的同名 schema，
 * 驱动里的 ownerOf() 也是这个兜底规则；达梦的「模式（可选）」留空时同理用登录用户同名模式；
 * 其他驱动仍用连接上配置的数据库。
 */
function defaultDatabaseOf(conn: Connection): string {
  if (conn.driver === 'oracle') return String(conn.user || '').trim().toUpperCase()
  // 达梦连接表单的「模式（可选）」留空时按登录用户同名模式，不要在模式列表里随便挑第一个
  if (conn.driver === 'dameng') {
    return String(conn.database || '').trim() || String(conn.user || '').trim().toUpperCase()
  }
  return conn.database || ''
}

/** 表格过滤栏只接受 WHERE 后面的条件：去掉用户顺手写的前缀 WHERE 和首尾空白 */
function normalizeFilterCondition(text: string): string {
  return String(text || '').trim().replace(/^where\s+/i, '')
}

/**
 * 这条 SQL 是不是改结构的语句（建/删/改表、库、视图…）。
 * 在编辑器里执行成功后要刷新侧栏的表列表与搜索结果，否则删掉的表还挂在左边。
 */
function isDdlSql(sql: string): boolean {
  const text = String(sql || '').replace(/^\s*(?:--[^\n]*\n|\/\*[\s\S]*?\*\/|\s)+/g, '')
  return /^(create|alter|drop|rename|truncate)\b/i.test(text)
}

/** 过滤条件执行失败时，把语句错误拼成一段能直接看的话 */
function describeFilterError(statement: StatementResult): string {
  const error = statement.error
  if (!error) return statement.sql || '执行失败'
  const lines = [error.message || '执行失败']
  if (error.detail) lines.push(error.detail)
  if (error.hint) lines.push(`提示：${error.hint}`)
  return lines.join('\n')
}

export function App() {
  const toast = useToast()
  const persisted = useRef<PersistedUi>(loadUi())

  const [connections, setConnections] = useState<Connection[]>([])
  const [drivers, setDrivers] = useState<DriverMeta[]>([
    { id: 'mysql', label: 'MySQL', defaultPort: 3306, quote: '`' },
    { id: 'postgres', label: 'PostgreSQL', defaultPort: 5432, quote: '"' },
  ])
  /**
   * 当前连接是否具备某项能力（query/browse/edit/ddl/users/routines/diagnose/binlog）。
   * meta 还没加载到时按「支持」处理，避免首屏把 MySQL/PG 的入口误伤。
   */
  const can = useCallback(
    (conn: Connection | null | undefined, capability: string) => {
      if (!conn) return false
      const meta = drivers.find((driver) => driver.id === conn.driver)
      if (!meta?.capabilities) return true
      return meta.capabilities.includes(capability)
    },
    [drivers],
  )
  const [loadingConnections, setLoadingConnections] = useState(true)
  const [activeConnId, setActiveConnId] = useState<string | null>(null)
  const [dbStates, setDbStates] = useState<Record<string, DbLoadState>>({})
  const dbStateRef = useRef<Record<string, DbLoadState>>({})

  const [tabs, setTabs] = useState<QueryTab[]>([])
  const [activeTabId, setActiveTabId] = useState<string | null>(null)
  const [schemaMap, setSchemaMap] = useState<Record<string, SQLNamespace>>({})
  const [refreshSignal, setRefreshSignal] = useState(0)

  /**
   * 暂存的单元格修改：编辑只改本地，点「保存」才落库。
   * 按标签页分开存，切换标签页不会丢；重新执行查询会清空（等于还原）。
   */
  const [pendingEdits, setPendingEdits] = useState<Record<string, PendingEdit[]>>({})
  const [pendingRows, setPendingRows] = useState<Record<string, PendingRowChanges>>({})
  const [savingEdits, setSavingEdits] = useState(false)
  /** 编辑器暴露的「取当前选中内容并执行」，让工具栏按钮与 Ctrl+Enter 行为一致 */
  const editorRunRef = useRef<(() => void) | null>(null)
  /** 取编辑器里的选中文本（分析时优先分析选区） */
  const editorSelectionRef = useRef<(() => string) | null>(null)
  /**
   * 侧栏当前选中的东西（库或表）。新建查询时优先用它决定默认库：
   * 选中了表就用表所在的库，否则用选中的库，再退回到标签页/连接默认库。
   */
  const [treeSelection, setTreeSelection] = useState<{ connId: string; database: string; table?: string } | null>(null)
  /** 正在拖动的标签（用于高亮和防止把标签拖到自己身上） */
  const dragTabRef = useRef<string | null>(null)
  const [dragTabId, setDragTabId] = useState<string | null>(null)
  const tabbarScrollRef = useRef<HTMLDivElement | null>(null)
  const [tabOverflow, setTabOverflow] = useState(false)
  const [tabMenu, setTabMenu] = useState<{ x: number; y: number } | null>(null)
  const tabOrder = tabs.map((tab) => tab.id).join(',')

  useEffect(() => {
    const strip = tabbarScrollRef.current
    if (!strip) return
    const update = () => {
      const overflow = strip.scrollWidth > strip.clientWidth + 1
      setTabOverflow(overflow)
      if (!overflow) setTabMenu(null)
    }
    update()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    observer?.observe(strip)
    window.addEventListener('resize', update)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', update)
    }
  }, [tabs.length])

  useEffect(() => {
    if (!activeTabId) return
    const frame = window.requestAnimationFrame(() => {
      const strip = tabbarScrollRef.current
      const active = strip
        ? [...strip.querySelectorAll<HTMLElement>('[data-tab-id]')].find((element) => element.dataset.tabId === activeTabId)
        : null
      if (!strip || !active) return
      const stripRect = strip.getBoundingClientRect()
      const tabRect = active.getBoundingClientRect()
      if (tabRect.left < stripRect.left) strip.scrollLeft += tabRect.left - stripRect.left - 12
      else if (tabRect.right > stripRect.right) strip.scrollLeft += tabRect.right - stripRect.right + 12
    })
    return () => window.cancelAnimationFrame(frame)
  }, [activeTabId, tabOrder, tabOverflow])

  /**
   * 切换「当前连接」：侧栏点连接、点标签、编辑器里切换连接都走这里。
   * 侧栏选中的库/表如果属于别的连接，一并清掉，
   * 否则新建查询、顶部按钮还会盯着上一次选中的那个连接。
   */
  const focusConnection = useCallback((connId: string) => {
    if (!connId) return
    setActiveConnId(connId)
    setTreeSelection((prev) => (prev && prev.connId !== connId ? null : prev))
  }, [])

  const [dialog, setDialog] = useState<{ mode: 'create' | 'edit'; conn?: Connection } | null>(null)
  /** 保存查询弹窗：记住要保存的 SQL 和所属查询标签页 */
  const [saveQueryTarget, setSaveQueryTarget] = useState<{ tabId: string; sql: string } | null>(null)
  const [savedQueriesOpen, setSavedQueriesOpen] = useState(false)
  const [convertOpen, setConvertOpen] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<Connection | null>(null)

  // 表级操作弹窗
  const [designer, setDesigner] = useState<{
    mode: 'create' | 'alter'
    conn: Connection
    database: string
    schema?: string
    table?: string
  } | null>(null)
  /** 索引设计器：双击树里的索引打开 */
  const [indexDesigner, setIndexDesigner] = useState<{
    conn: Connection
    database: string
    schema: string
    table: string
    indexName?: string
  } | null>(null)
  const [copyTarget, setCopyTarget] = useState<{ conn: Connection; database: string; schema?: string; table: string } | null>(null)
  const [exportTarget, setExportTarget] = useState<{
    conn: Connection
    database: string
    schema?: string
    table: string
    rowCount?: number
  } | null>(null)
  const [importTarget, setImportTarget] = useState<{
    conn: Connection
    database: string
    schema?: string
    table: string
    columns: ColumnInfo[]
  } | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [valueViewer, setValueViewer] = useState<{ column: { name: string; type: string }; value: unknown; rowIndex: number } | null>(null)

  const [sidebarWidth, setSidebarWidth] = useState(() => clamp(persisted.current.sidebarWidth ?? 360, 210, 640))
  const [editorHeight, setEditorHeight] = useState(() => clamp(persisted.current.editorHeight ?? 240, 120, 640))

  const tabSeq = useRef(0)
  const querySeq = useRef(0)

  useEffect(() => {
    const payload: PersistedUi = { sidebarWidth, editorHeight }
    localStorage.setItem(LS_KEY, JSON.stringify(payload))
  }, [sidebarWidth, editorHeight])

  /* ---------------- 连接 ---------------- */

  const loadConnections = useCallback(async () => {
    setLoadingConnections(true)
    try {
      const result = await api.listConnections()
      setConnections(result.connections)
      // 启动时不自动选中/展开第一条连接；只有之前选中的连接还在时才保留它
      setActiveConnId((prev) => result.connections.find((c) => c.id === prev)?.id ?? null)
    } catch (err) {
      toast.err((err as ApiError).message)
    } finally {
      setLoadingConnections(false)
    }
  }, [toast])

  const refreshDrivers = useCallback(() => {
    api
      .meta()
      .then((result) => setDrivers(result.drivers))
      .catch(() => {})
  }, [])

  useEffect(() => {
    void loadConnections()
    refreshDrivers()
    // 只在首屏加载一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const connectionByIdRef = useRef<Map<string, Connection>>(new Map())
  useEffect(() => {
    connectionByIdRef.current = new Map(connections.map((c) => [c.id, c]))
  }, [connections])

  const loadDatabases = useCallback(
    (connId: string, force = false) => {
      const current = dbStateRef.current[connId]
      if (!force && current && (current.status === 'loading' || current.status === 'ready')) return
      dbStateRef.current = { ...dbStateRef.current, [connId]: { status: 'loading' } }
      setDbStates(dbStateRef.current)
      api
        .listDatabases(connId)
        .then((result) => {
          dbStateRef.current = {
            ...dbStateRef.current,
            [connId]: { status: 'ready', list: result.databases, serverVersion: result.serverVersion ?? null },
          }
          setDbStates(dbStateRef.current)
          setTabs((prev) =>
            prev.map((tab) => {
              if (tab.connectionId !== connId || tab.database || tab.response) return tab
              const conn = connectionByIdRef.current.get(connId)
              const preferred =
                (conn ? defaultDatabaseOf(conn) : '') ||
                result.databases.find((db) => !db.system)?.name ||
                ''
              return preferred ? { ...tab, database: preferred } : tab
            }),
          )
        })
        .catch((err) => {
          dbStateRef.current = { ...dbStateRef.current, [connId]: { status: 'error', error: (err as ApiError).message } }
          setDbStates(dbStateRef.current)
        })
    },
    [],
  )

  /* ---------------- 补全 schema ---------------- */

  const handleTablesLoaded = useCallback((connId: string, database: string, tables: TableInfo[]) => {
    setSchemaMap((prev) => {
      const key = `${connId}::${database}`
      const existing = prev[key] ?? {}
      const next: Record<string, string[]> = { ...(existing as Record<string, string[]>) }
      for (const table of tables) {
        if (!(table.name in next)) next[table.name] = []
      }
      return { ...prev, [key]: next }
    })
  }, [])

  const handleColumnsLoaded = useCallback(
    (connId: string, database: string, _schema: string, table: string, columns: ColumnInfo[]) => {
      setSchemaMap((prev) => {
        const key = `${connId}::${database}`
        const existing = (prev[key] ?? {}) as Record<string, string[]>
        return { ...prev, [key]: { ...existing, [table]: columns.map((column) => column.name) } }
      })
    },
    [],
  )

  /* ---------------- 标签页 ---------------- */

  const nextTabId = () => {
    tabSeq.current += 1
    return `tab-${tabSeq.current}`
  }

  /**
   * 新建查询时的默认库，优先级：
   * 1. 侧栏选中的表所在库（用户刚点了某张表，多半就想在它那个库里查）
   * 2. 侧栏选中的库
   * 3. 当前标签页的库
   * 4. 连接自己的默认库
   */
  const pickDatabase = useCallback(
    (conn: Connection) => {
      if (treeSelection && treeSelection.connId === conn.id && treeSelection.database) return treeSelection.database
      const current = tabs.find((tab) => tab.id === activeTabId)
      if (current && current.connectionId === conn.id && current.database) return current.database
      return defaultDatabaseOf(conn)
    },
    [activeTabId, tabs, treeSelection],
  )

  const openQueryTab = useCallback((conn: Connection, database?: string, initialSql = '', title?: string) => {
    querySeq.current += 1
    const tab: QueryTab = {
      id: nextTabId(),
      kind: 'query',
      title: title ?? `查询 ${querySeq.current}`,
      connectionId: conn.id,
      database: database ?? defaultDatabaseOf(conn),
      sql: initialSql,
      running: false,
      runSeq: 0,
    }
    setTabs((prev) => [...prev, tab])
    setActiveTabId(tab.id)
    focusConnection(conn.id)
    return tab
  }, [focusConnection])

  /** 打开工具面板标签（历史 / 审计 / 诊断）；同类只开一个，重复点击就切换过去 */
  const openToolTab = useCallback(
    (tool: ToolKind, conn: Connection | null | undefined, database?: string) => {
      const titleMap: Record<ToolKind, string> = {
        history: 'SQL 历史',
        audit: '操作审计',
        diagnose: '诊断',
      }
      const existing = tabs.find((item) => item.kind === 'tool' && item.tool === tool)
      if (existing) {
        // 同类工具只开一个：换了连接再点时要把面板切到新连接，
        // 否则诊断/历史还停在上一个连接上（侧栏已经选中了新连接）。
        if (conn) {
          const nextDatabase = database || pickDatabase(conn)
          setTabs((prev) =>
            prev.map((item) =>
              item.id === existing.id
                ? { ...item, connectionId: conn.id, database: nextDatabase, error: undefined }
                : item,
            ),
          )
          focusConnection(conn.id)
        }
        setActiveTabId(existing.id)
        return
      }
      querySeq.current += 1
      const tab: QueryTab = {
        id: nextTabId(),
        kind: 'tool',
        title: titleMap[tool],
        tool,
        connectionId: conn?.id ?? activeConnId ?? '',
        database: database ?? (conn ? defaultDatabaseOf(conn) : ''),
        sql: '',
        running: false,
        runSeq: 0,
      }
      setTabs((prev) => [...prev, tab])
      setActiveTabId(tab.id)
      if (conn) focusConnection(conn.id)
    },
    [tabs, activeConnId, pickDatabase, focusConnection],
  )

  /** 新建视图 / 函数 / 触发器：给一份骨架，用户在编辑器里补全后执行 */
  const newObject = useCallback(
    (conn: Connection, database: string, schema: string, kind: 'tables' | 'views' | 'routines' | 'triggers') => {
      if (kind === 'tables') {
        setDesigner({ mode: 'create', conn, database, schema })
        return
      }
      const target = conn.driver === 'postgres' && schema ? `${schema}.` : ''
      const skeleton: Record<string, string> = {
        views:
          conn.driver === 'postgres'
            ? `CREATE OR REPLACE VIEW ${target}new_view AS\nSELECT *\n  FROM ${target}your_table\n WHERE 1 = 1;\n`
            : `CREATE OR REPLACE VIEW \`new_view\` AS\nSELECT *\n  FROM \`your_table\`\n WHERE 1 = 1;\n`,
        routines:
          conn.driver === 'postgres'
            ? `CREATE OR REPLACE FUNCTION ${target}new_func(arg integer)\nRETURNS integer\nLANGUAGE plpgsql\nAS $$\nBEGIN\n  RETURN arg + 1;\nEND;\n$$;\n`
            : `DROP PROCEDURE IF EXISTS \`new_proc\`;\nDELIMITER $$\nCREATE PROCEDURE \`new_proc\`(IN arg INT)\nBEGIN\n  SELECT arg + 1 AS result;\nEND$$\nDELIMITER ;\n`,
        triggers:
          conn.driver === 'postgres'
            ? `CREATE OR REPLACE FUNCTION ${target}new_trigger_fn()\nRETURNS trigger\nLANGUAGE plpgsql\nAS $$\nBEGIN\n  -- NEW / OLD 可用\n  RETURN NEW;\nEND;\n$$;\n\nCREATE TRIGGER new_trigger\nAFTER INSERT ON ${target}your_table\nFOR EACH ROW\nEXECUTE FUNCTION ${target}new_trigger_fn();\n`
            : `DELIMITER $$\nCREATE TRIGGER \`new_trigger\`\nAFTER INSERT ON \`your_table\`\nFOR EACH ROW\nBEGIN\n  -- NEW / OLD 可用\nEND$$\nDELIMITER ;\n`,
      }
      const titles = { views: '新建视图', routines: '新建函数', triggers: '新建触发器' }
      openQueryTab(conn, database, skeleton[kind] ?? '', titles[kind as 'views'])
      toast.info('已放入骨架 SQL，改好后按 Ctrl+Enter 执行')
    },
    [openQueryTab, toast],
  )

  /** 把对象定义读出来放进新查询页签，改完执行即可（等价的「编辑」） */
  const editObject = useCallback(
    async (
      conn: Connection,
      database: string,
      payload: { type: string; name: string; schema?: string; table?: string; routineType?: string },
    ) => {
      try {
        const result = await api.objectDefinition({
          connectionId: conn.id,
          database,
          schema: payload.schema,
          type: payload.type,
          name: payload.name,
          table: payload.table,
        })
        if (!result.sql) {
          toast.err('没有取到定义（可能权限不足）')
          return
        }
        openQueryTab(conn, database, result.sql, `编辑 ${payload.name}`)
        toast.info(`已载入 ${payload.name} 的定义，修改后按 Ctrl+Enter 执行`)
      } catch (err) {
        toast.err((err as ApiError).message)
      }
    },
    [openQueryTab, toast],
  )

  const [dropTarget, setDropTarget] = useState<{
    conn: Connection
    database: string
    type: string
    name: string
    schema?: string
    table?: string
    routineType?: string
  } | null>(null)
  const [dropping, setDropping] = useState(false)

  /** 清空表确认弹窗 */
  const [truncateTarget, setTruncateTarget] = useState<{
    conn: Connection
    database: string
    name: string
    schema?: string
    rows?: number
  } | null>(null)
  const [truncating, setTruncating] = useState(false)

  /** 新建 / 删除数据库弹窗 */
  const [dbDialog, setDbDialog] = useState<
    { mode: 'create'; conn: Connection } | { mode: 'drop'; conn: Connection; database: string } | null
  >(null)
  /** 整库导入弹窗 */
  const [dbImportTarget, setDbImportTarget] = useState<{ conn: Connection; database: string } | null>(null)
  /** 整库导出进度弹窗 */
  const [dbExportTarget, setDbExportTarget] = useState<{ conn: Connection; database: string } | null>(null)
  /** 用户管理弹窗 */
  const [userManagerConn, setUserManagerConn] = useState<Connection | null>(null)
  /** SQL 性能分析弹窗的目标 */
  const [analyzeTarget, setAnalyzeTarget] = useState<{ conn: Connection; database: string; sql: string } | null>(null)
  /** 设置弹窗 */
  const [settingsOpen, setSettingsOpen] = useState(false)
  /** 帮助 → 关于（版本、自动检查更新、检查更新按钮） */
  const [aboutOpen, setAboutOpen] = useState(false)
  /** 自动更新状态：null 表示浏览器环境/还没取到，不渲染更新弹窗 */
  const [updateState, setUpdateState] = useState<UpdateState | null>(null)
  const [truncateOpts, setTruncateOpts] = useState({ restartIdentity: true, cascade: false })
  // confirmTruncate 依赖 execute，定义见 insertRow 之后

  const confirmDrop = useCallback(async () => {
    if (!dropTarget) return
    setDropping(true)
    try {
      await api.dropObject({
        connectionId: dropTarget.conn.id,
        database: dropTarget.database,
        schema: dropTarget.schema,
        type: dropTarget.type,
        name: dropTarget.name,
        table: dropTarget.table,
        routineType: dropTarget.routineType,
      })
      toast.ok(`已删除 ${dropTarget.name}`)
      setDropTarget(null)
      setRefreshSignal((value) => value + 1)
      void loadDatabases(dropTarget.conn.id, true)
      // 关掉指向这个对象的标签页
      setTabs((prev) =>
        prev.filter(
          (tab) =>
            !(
              tab.table === dropTarget.name &&
              tab.connectionId === dropTarget.conn.id &&
              tab.database === dropTarget.database
            ),
        ),
      )
    } catch (err) {
      toast.err((err as ApiError).message)
    } finally {
      setDropping(false)
    }
  }, [dropTarget, loadDatabases, toast])

  const execute = useCallback(
    async (tab: QueryTab, sqlOverride?: string, options?: { filterRun?: boolean }) => {
      /** 表格过滤栏触发的查询：失败时保留上一份数据，把错误放到单独的浮层里 */
      const filterRun = Boolean(options?.filterRun)
      const condition = tab.kind === 'table' ? normalizeFilterCondition(tab.filter ?? '') : ''
      const text = (
        sqlOverride ??
        (tab.kind === 'table'
          ? buildPreviewSql(
              tab.driver || 'mysql',
              tab.database,
              tab.schema || tab.database,
              tab.table || tab.title,
              undefined,
              condition,
            )
          : tab.sql)
      ).trim()
      if (!text) {
        toast.err('请先输入要执行的 SQL')
        return
      }
      const runSeq = tab.runSeq + 1
      setActiveTabId(tab.id)
      // 在哪个标签里执行，当前连接就跟着这个标签走（侧栏/状态栏别停在别的连接上）
      focusConnection(tab.connectionId)
      // 重新执行等于放弃未保存的修改（数据以数据库为准）
      setPendingEdits((prev) => (prev[tab.id]?.length ? { ...prev, [tab.id]: [] } : prev))
      setPendingRows((prev) => {
        const current = prev[tab.id]
        if (!current || (!current.inserts.length && !current.deletes.length)) return prev
        return { ...prev, [tab.id]: { inserts: [], deletes: [] } }
      })
      setTabs((prev) =>
        prev.map((item) =>
          item.id === tab.id
            ? {
                ...item,
                running: true,
                error: undefined,
                runSeq,
                // 过滤失败时还要回到上一份数据，所以过滤查询先不清旧结果
                response: filterRun ? item.response : undefined,
              }
            : item,
        ),
      )
      const startedAt = performance.now()
      try {
        const response = await api.runQuery({
          connectionId: tab.connectionId,
          database: tab.database || undefined,
          sql: text,
          // 默认「遇错继续」：多语句脚本里能跑的都跑掉，失败的单独列出来
          stopOnError: tab.stopOnError ?? false,
          transaction: tab.wrapTransaction ?? false,
          // 表标签页的「看数据」属于后台预览：不写 SQL 历史
          skipHistory: tab.kind === 'table',
          // 表标签页知道自己看的是哪张表：告诉驱动，结果集才能拿到回表编辑的上下文
          target:
            tab.kind === 'table' && (tab.table || tab.title)
              ? { schema: tab.schema || tab.database, table: tab.table || tab.title }
              : undefined,
        })
        const durationMs = Math.round(performance.now() - startedAt)
        if (filterRun) {
          const failed = response.statements.find((statement) => statement.status === 'error')
          if (failed) {
            // 条件写错：保留上一份数据，只把原因交给浮层显示
            setTabs((prev) =>
              prev.map((item) =>
                item.id === tab.id
                  ? { ...item, running: false, filterError: describeFilterError(failed), error: undefined }
                  : item,
              ),
            )
            return
          }
        }
        setTabs((prev) =>
          prev.map((item) =>
            item.id === tab.id
              ? { ...item, running: false, response, durationMs, error: undefined, filterError: undefined }
              : item,
          ),
        )
        // 执行了改结构的 SQL：侧栏的库/表列表与搜索结果也要跟着刷新
        if (
          !response.transaction?.rolledBack &&
          response.statements.some((statement) => statement.status !== 'error' && isDdlSql(statement.sql))
        ) {
          setRefreshSignal((value) => value + 1)
          loadDatabases(tab.connectionId, true)
        }
        const failedList = response.statements.filter((s) => s.status === 'error')
        const okCount = response.statements.length - failedList.length
        if (failedList.length) {
          // 有成功也有失败时给个汇总；全失败直接看「失败」页就够了
          if (okCount > 0) {
            toast.err(`${failedList.length} 条失败 / 共 ${response.statements.length} 条，已汇总到「失败」页`)
          }
        }
      } catch (err) {
        const message = (err as ApiError).message
        if (filterRun) {
          setTabs((prev) =>
            prev.map((item) =>
              item.id === tab.id ? { ...item, running: false, filterError: message, error: undefined } : item,
            ),
          )
          return
        }
        setTabs((prev) =>
          prev.map((item) => (item.id === tab.id ? { ...item, running: false, error: message } : item)),
        )
      }
    },
    [toast, focusConnection, loadDatabases],
  )

  /** 刷新当前标签：表标签重新取这张表的数据，查询标签重跑当前 SQL */
  const refreshActive = useCallback(
    (tab: QueryTab) => {
      if (tab.kind === 'tool') return
      // 表标签有过滤条件时，刷新也带着条件走；失败时保留旧数据
      void execute(tab, undefined, {
        filterRun: tab.kind === 'table' && Boolean(normalizeFilterCondition(tab.filter ?? '')),
      })
    },
    [execute],
  )

  const openTableTab = useCallback(
    (conn: Connection, database: string, table: TableInfo, view: 'data' | 'structure' = 'data') => {
      const existing = tabs.find(
        (tab) => tab.kind === 'table' && tab.connectionId === conn.id && tab.database === database && tab.table === table.name,
      )
      if (existing) {
        setActiveTabId(existing.id)
        focusConnection(conn.id)
        setTabs((prev) => prev.map((item) => (item.id === existing.id ? { ...item, view } : item)))
        if (view === 'data' && !existing.response && !existing.running) {
          void execute(existing, undefined, {
            filterRun: Boolean(normalizeFilterCondition(existing.filter ?? '')),
          })
        }
        return
      }
      const sql = buildPreviewSql(conn.driver, database, table.schema, table.name)
      const tab: QueryTab = {
        id: nextTabId(),
        kind: 'table',
        title: table.name,
        table: table.name,
        driver: conn.driver,
        connectionId: conn.id,
        database,
        schema: table.schema,
        sql,
        running: false,
        runSeq: 0,
        view,
      }
      setTabs((prev) => [...prev, tab])
      setActiveTabId(tab.id)
      focusConnection(conn.id)
      if (view === 'data') void execute(tab)
    },
    [execute, tabs, focusConnection],
  )

  const closeTab = useCallback(
    (tabId: string) => {
      const index = tabs.findIndex((tab) => tab.id === tabId)
      if (index < 0) return
      const rest = tabs.filter((tab) => tab.id !== tabId)
      setTabs(rest)
      if (activeTabId === tabId) {
        const next = rest[Math.min(index, rest.length - 1)] ?? null
        setActiveTabId(next?.id ?? null)
        if (next) focusConnection(next.connectionId)
      }
    },
    [tabs, activeTabId, focusConnection],
  )

  const updateTab = useCallback((tabId: string, patch: Partial<QueryTab>) => {
    setTabs((prev) => prev.map((tab) => (tab.id === tabId ? { ...tab, ...patch } : tab)))
  }, [])

  /** 关闭全部标签（保留空工作区，不弹确认，和单个关闭行为一致） */
  const closeAllTabs = useCallback(() => {
    setTabs([])
    setActiveTabId(null)
  }, [])

  /** 拖动标签时实时换位：把 fromId 插到 toId 当前所在的位置 */
  const moveTab = useCallback((fromId: string, toId: string) => {
    if (fromId === toId) return
    setTabs((prev) => {
      const from = prev.findIndex((tab) => tab.id === fromId)
      const to = prev.findIndex((tab) => tab.id === toId)
      if (from < 0 || to < 0) return prev
      const next = [...prev]
      const [moved] = next.splice(from, 1)
      next.splice(to, 0, moved)
      return next
    })
  }, [])

  /**
   * 单元格写回：用主键定位行 → 调 /rows/update → 成功后只改本地这一格。
   * 不改动其他行，也不重跑查询（避免打断用户、也避免触发额外副作用）。
   */
  const commitCell = useCallback(
    async (
      tabId: string,
      statementIndex: number,
      rowIndex: number,
      colIndex: number,
      value: unknown,
      expectedValue?: unknown,
    ): Promise<boolean> => {
      const tab = tabs.find((item) => item.id === tabId)
      const statement = tab?.response?.statements[statementIndex]
      const edit = statement?.edit
      if (!tab || !statement || !edit) return false
      if (!edit.primaryKey.length) {
        toast.err('该表没有主键，无法定位要修改的行')
        return false
      }

      const columnName = edit.columns[colIndex]
      if (!columnName) {
        toast.err('无法确定要修改的列')
        return false
      }

      const key = edit.primaryKey.map((name) => {
        const index = edit.columns.indexOf(name)
        return { column: name, value: index >= 0 ? statement.rows?.[rowIndex]?.[index] ?? null : null }
      })

      // 乐观锁：把「这一格原来的值」一起带上，只有它没被别人改过才落库
      // 暂存编辑时由调用方传入编辑前的值（NULL 传 null），避免保存过程中被其他改动覆盖
      const oldValue =
        expectedValue !== undefined ? expectedValue : statement.rows?.[rowIndex]?.[colIndex] ?? null

      try {
        const result = await api.updateRows({
          connectionId: tab.connectionId,
          database: tab.database || undefined,
          schema: edit.schema,
          table: edit.table,
          key,
          changes: [{ column: columnName, value }],
          expected: [{ column: columnName, value: oldValue }],
        })

        if (!result.affectedRows) {
          if (result.reason === 'changed') {
            toast.err('这行已被其他人修改（该列的值已变化），请重新执行查询后再改')
          } else if (result.reason === 'missing') {
            toast.err('这行已被删除')
          } else {
            toast.info('值没有变化')
          }
          return result.reason === 'unchanged'
        }

        setTabs((prev) =>
          prev.map((item) => {
            if (item.id !== tabId || !item.response) return item
            return {
              ...item,
              response: {
                ...item.response,
                statements: item.response.statements.map((entry, index) => {
                  if (index !== statementIndex || !entry.rows) return entry
                  return {
                    ...entry,
                    rows: entry.rows.map((row, ri) =>
                      ri === rowIndex ? row.map((cell, ci) => (ci === colIndex ? value : cell)) : row,
                    ),
                  }
                }),
              },
            }
          }),
        )
        toast.ok(`已更新 ${edit.table}.${columnName}`)
        return true
      } catch (err) {
        toast.err((err as ApiError).message)
        return false
      }
    },
    [tabs, toast],
  )

  /** 暂存一次单元格修改（不落库） */
  const stageEdit = useCallback(
    (tabId: string, edit: PendingEdit) => {
      setPendingEdits((prev) => {
        const list = prev[tabId] ?? []
        // 同一格重复编辑只保留最后一次，原始值保持第一次的
        const existing = list.find(
          (item) =>
            item.statementIndex === edit.statementIndex &&
            item.rowIndex === edit.rowIndex &&
            item.colIndex === edit.colIndex,
        )
        if (existing) {
          return {
            ...prev,
            [tabId]: list.map((item) => (item === existing ? { ...edit, original: existing.original } : item)),
          }
        }
        return { ...prev, [tabId]: [...list, edit] }
      })
    },
    [],
  )

  const discardEdits = useCallback((tabId: string) => {
    setPendingEdits((prev) => ({ ...prev, [tabId]: [] }))
    setPendingRows((prev) => ({ ...prev, [tabId]: { inserts: [], deletes: [] } }))
  }, [])

  /** 加一个空白待插入行（只加在界面上，保存时才 INSERT） */
  const addPendingRow = useCallback(
    (tabId: string, statementIndex: number, initial?: Record<string, unknown>) => {
      const key = `new-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
      setPendingRows((prev) => {
        const current = prev[tabId] ?? { inserts: [], deletes: [] }
        return {
          ...prev,
          [tabId]: {
            ...current,
            inserts: [...current.inserts, { key, statementIndex, values: { ...(initial || {}) } }],
          },
        }
      })
    },
    [],
  )

  /** 改待插入行的某个字段 */
  const setPendingRowValue = useCallback(
    (tabId: string, rowKey: string, column: string, value: unknown) => {
      setPendingRows((prev) => {
        const current = prev[tabId] ?? { inserts: [], deletes: [] }
        return {
          ...prev,
          [tabId]: {
            ...current,
            inserts: current.inserts.map((row) =>
              row.key === rowKey ? { ...row, values: { ...row.values, [column]: value } } : row,
            ),
          },
        }
      })
    },
    [],
  )

  /** 移除一个还没保存的新行（不入库，直接丢草稿） */
  const removePendingRow = useCallback((tabId: string, rowKey: string) => {
    setPendingRows((prev) => {
      const current = prev[tabId] ?? { inserts: [], deletes: [] }
      return {
        ...prev,
        [tabId]: { ...current, inserts: current.inserts.filter((row) => row.key !== rowKey) },
      }
    })
  }, [])
  /** 标记/取消标记一行待删除 */
  const togglePendingDelete = useCallback((tabId: string, rowIndex: number) => {
    setPendingRows((prev) => {
      const current = prev[tabId] ?? { inserts: [], deletes: [] }
      const has = current.deletes.includes(rowIndex)
      return {
        ...prev,
        [tabId]: {
          ...current,
          deletes: has ? current.deletes.filter((index) => index !== rowIndex) : [...current.deletes, rowIndex],
        },
      }
    })
  }, [])

  /** 结果里第一个「可编辑的行集」语句下标（表标签页通常就是它） */
  const insertStatementIndex = (tab: QueryTab) =>
    tab.response?.statements.findIndex((statement) => statement.kind === 'rows' && statement.edit) ?? 0

  /** 保存：单元格修改 + 新增行 + 删除行，一次提交 */
  const saveEdits = useCallback(
    async (tabId: string) => {
      const edits = pendingEdits[tabId] ?? []
      const rows = pendingRows[tabId] ?? { inserts: [], deletes: [] }
      if (!edits.length && !rows.inserts.length && !rows.deletes.length) return

      const tab = tabs.find((item) => item.id === tabId)
      if (!tab) return

      setSavingEdits(true)
      let okCount = 0
      const failedEdits: PendingEdit[] = []
      const failedInserts: PendingInsertRow[] = []
      const failedDeletes: number[] = []
      let structureChanged = false

      try {
        // 先删后插再改：删除腾出的唯一键可以立刻复用
        for (const rowIndex of rows.deletes) {
          const statementIndex = insertStatementIndex(tab)
          const statement = tab.response?.statements[statementIndex]
          const edit = statement?.edit
          if (!edit || !edit.primaryKey.length) {
            failedDeletes.push(rowIndex)
            continue
          }
          const key = edit.primaryKey.map((name) => {
            const columnIndex = edit.columns.indexOf(name)
            return {
              column: name,
              value: columnIndex >= 0 ? statement.rows?.[rowIndex]?.[columnIndex] ?? null : null,
            }
          })
          try {
            const result = await api.deleteRows({
              connectionId: tab.connectionId,
              database: tab.database || undefined,
              schema: edit.schema,
              table: edit.table,
              keys: [key],
            })
            if (result.deletedRows) {
              okCount += 1
              structureChanged = true
            } else {
              failedDeletes.push(rowIndex)
            }
          } catch (err) {
            toast.err((err as ApiError).message)
            failedDeletes.push(rowIndex)
          }
        }

        for (const insert of rows.inserts) {
          const statement = tab.response?.statements[insert.statementIndex]
          const edit = statement?.edit
          if (!edit) {
            failedInserts.push(insert)
            continue
          }
          const values = Object.entries(insert.values).map(([column, value]) => ({ column, value }))
          if (!values.length) {
            toast.err('新增行还没有填任何字段')
            failedInserts.push(insert)
            continue
          }
          try {
            await api.insertRow({
              connectionId: tab.connectionId,
              database: tab.database || undefined,
              schema: edit.schema,
              table: edit.table,
              values,
            })
            okCount += 1
            structureChanged = true
          } catch (err) {
            toast.err((err as ApiError).message)
            failedInserts.push(insert)
          }
        }

        for (const edit of edits) {
          // 待删除的行不用再改
          if (rows.deletes.includes(edit.rowIndex) && !failedDeletes.includes(edit.rowIndex)) continue
          const ok = await commitCell(
            tabId,
            edit.statementIndex,
            edit.rowIndex,
            edit.colIndex,
            edit.value,
            edit.original,
          )
          if (ok) okCount += 1
          else failedEdits.push(edit)
        }
      } finally {
        setSavingEdits(false)
        setPendingEdits((prev) => ({ ...prev, [tabId]: failedEdits }))
        setPendingRows((prev) => ({ ...prev, [tabId]: { inserts: failedInserts, deletes: failedDeletes } }))
      }

      // 有增删行时重跑一次，拿到自增值与真实顺序
      if (structureChanged && !failedInserts.length && !failedDeletes.length) {
        const fresh = tabs.find((item) => item.id === tabId)
        if (fresh) {
          await execute({ ...fresh, response: undefined })
        }
      }

      if (okCount && !failedEdits.length && !failedInserts.length && !failedDeletes.length) {
        toast.ok(`已保存 ${okCount} 处修改`)
      } else if (okCount) {
        toast.err(`已保存 ${okCount} 处，还有 ${failedEdits.length + failedInserts.length + failedDeletes.length} 处失败（已保留）`)
      }
    },
    [commitCell, execute, pendingEdits, pendingRows, tabs, toast],
  )

  /** 删除选中行；成功后本地移除，不重跑查询 */
  const deleteRow = useCallback(
    async (tabId: string, statementIndex: number, rowIndex: number, quiet = false): Promise<boolean> => {
      const tab = tabs.find((item) => item.id === tabId)
      const statement = tab?.response?.statements[statementIndex]
      const edit = statement?.edit
      if (!tab || !statement || !edit) return false
      if (!edit.primaryKey.length) {
        toast.err('该表没有主键，无法定位要删除的行')
        return false
      }

      const key = edit.primaryKey.map((name) => {
        const index = edit.columns.indexOf(name)
        return { column: name, value: index >= 0 ? statement.rows?.[rowIndex]?.[index] ?? null : null }
      })

      try {
        const result = await api.deleteRows({
          connectionId: tab.connectionId,
          database: tab.database || undefined,
          schema: edit.schema,
          table: edit.table,
          keys: [key],
        })

        if (!result.deletedRows) {
          if (!quiet) toast.err('没有删到行，可能已被其他人删除')
          return false
        }

        setTabs((prev) =>
          prev.map((item) => {
            if (item.id !== tabId || !item.response) return item
            return {
              ...item,
              response: {
                ...item.response,
                statements: item.response.statements.map((entry, index) => {
                  if (index !== statementIndex || !entry.rows) return entry
                  return {
                    ...entry,
                    rows: entry.rows.filter((_, ri) => ri !== rowIndex),
                    rowCount: Math.max(0, (entry.rowCount ?? entry.rows.length) - 1),
                  }
                }),
              },
            }
          }),
        )
        if (!quiet) toast.ok(`已删除 ${edit.table} 中的 1 行`)
        return true
      } catch (err) {
        if (!quiet) toast.err((err as ApiError).message)
        return false
      }
    },
    [tabs, toast],
  )

  /** 插入一行；成功后重新执行查询，让新行按排序出现在正确位置 */
  const insertRow = useCallback(
    async (tabId: string, statementIndex: number, values: Array<{ column: string; value: unknown }>): Promise<boolean> => {
      const tab = tabs.find((item) => item.id === tabId)
      const edit = tab?.response?.statements[statementIndex]?.edit
      if (!tab || !edit) return false

      try {
        const result = await api.insertRow({
          connectionId: tab.connectionId,
          database: tab.database || undefined,
          schema: edit.schema,
          table: edit.table,
          values,
        })
        if (!result.affectedRows) {
          toast.err('插入没有生效')
          return false
        }
        toast.ok(`已插入 1 行${result.insertId ? `（ID ${result.insertId}）` : ''}，正在刷新结果…`)
        // 新行的位置取决于查询的排序/过滤，重跑一次最稳妥
        void execute(tab)
        return true
      } catch (err) {
        toast.err((err as ApiError).message)
        return false
      }
    },
    [tabs, toast, execute],
  )

  /** 清空表：TRUNCATE 不可回滚，确认后刷新树与已打开的表页签 */
  const confirmTruncate = useCallback(async () => {
    if (!truncateTarget) return
    setTruncating(true)
    try {
      await api.truncateTable({
        connectionId: truncateTarget.conn.id,
        database: truncateTarget.database,
        schema: truncateTarget.schema,
        table: truncateTarget.name,
        restartIdentity: truncateTarget.conn.driver === 'postgres' ? truncateOpts.restartIdentity : undefined,
        cascade: truncateTarget.conn.driver === 'postgres' ? truncateOpts.cascade : undefined,
      })
      toast.ok(`已清空 ${truncateTarget.name}`)
      setTruncateTarget(null)
      setRefreshSignal((value) => value + 1)
      void loadDatabases(truncateTarget.conn.id, true)
      for (const tab of tabs) {
        if (
          tab.table === truncateTarget.name &&
          tab.connectionId === truncateTarget.conn.id &&
          tab.database === truncateTarget.database
        ) {
          void execute(tab)
        }
      }
    } catch (err) {
      toast.err((err as ApiError).message)
    } finally {
      setTruncating(false)
    }
  }, [execute, loadDatabases, tabs, toast, truncateOpts, truncateTarget])

  const activeTab = useMemo(() => tabs.find((tab) => tab.id === activeTabId) ?? null, [tabs, activeTabId])
  /**
   * 当前连接。以「最近点的连接/标签」activeConnId 为准：
   * 侧栏点了达梦，即使前台还开着 SQL Server 的标签，顶部按钮和状态栏也应该显示达梦；
   * 点回标签时 activeConnId 会跟着标签走（见 focusConnection）。
   */
  const activeConnection = useMemo(
    () =>
      connections.find((conn) => conn.id === activeConnId) ??
      connections.find((conn) => conn.id === activeTab?.connectionId) ??
      null,
    [connections, activeTab, activeConnId],
  )

  /**
   * 「新建查询」用的连接与默认库：
   * 1. 侧栏当前选中的连接（选中了库/表就跟着这个连接走）；
   * 2. 当前激活标签页的连接；
   * 3. 最近点过的连接（由 activeConnection 兜底）。
   */
  const newQueryTarget = useCallback((): { conn: Connection; database: string } | null => {
    const selected = treeSelection ? connections.find((conn) => conn.id === treeSelection.connId) : null
    const conn = selected ?? activeConnection
    if (!conn) return null
    return { conn, database: pickDatabase(conn) }
  }, [treeSelection, connections, activeConnection, pickDatabase])

  /** 所有「新建查询」入口共用的动作：跟着侧栏选中的连接走 */
  const createQueryTab = useCallback(() => {
    const target = newQueryTarget()
    if (target) openQueryTab(target.conn, target.database)
  }, [newQueryTarget, openQueryTab])

  /**
   * 桌面版中文菜单通过 executeJavaScript 派发 'dbshell:menu' 事件，
   * 这里接住并映射成对应动作（浏览器里没有这个事件，自然不触发）。
   * 直接依赖实际用到的值，比维护一堆 ref 简单也更容易看懂。
   */
  useEffect(() => {
    const onMenu = (event: Event) => {
      const action = (event as CustomEvent<string>).detail
      if (action === 'new-connection') setDialog({ mode: 'create' })
      if (action === 'settings') setSettingsOpen(true)
      if (action === 'about') setAboutOpen(true)
      if (action === 'check-update') {
        const bridge = desktopUpdates()
        if (bridge) void bridge.check({ manual: true })
      }
      if (action === 'download-installer') {
        // 「获取最新版本安装包」：先弹确认，确认后才下载存到系统下载目录（不安装）
        const bridge = desktopUpdates()
        if (bridge) void bridge.prepareSave()
      }
      if (action === 'new-query') {
        const target = newQueryTarget()
        if (target) openQueryTab(target.conn, target.database)
      }
    }
    window.addEventListener('dbshell:menu', onMenu)
    return () => window.removeEventListener('dbshell:menu', onMenu)
  }, [newQueryTarget, openQueryTab])

  /**
   * 自动更新：主进程在启动后静默检查，发现新版本会推送状态过来。
   * 浏览器里没有这段接口，updateState 保持 null，界面上什么都不显示。
   */
  useEffect(() => {
    const bridge = desktopUpdates()
    if (!bridge) return
    let alive = true
    bridge
      .getState()
      .then((state) => {
        if (alive) setUpdateState(state)
      })
      .catch(() => {
        /* 取不到就当没有更新 */
      })
    const unsubscribe = bridge.onEvent((state) => setUpdateState(state))
    return () => {
      alive = false
      if (typeof unsubscribe === 'function') unsubscribe()
    }
  }, [])

  /* ---------------- 连接增删改 ---------------- */

  const handleActivate = useCallback((conn: Connection) => {
    focusConnection(conn.id)
  }, [focusConnection])

  const handleSaved = useCallback(
    (conn: Connection, mode: 'create' | 'edit') => {
      setConnections((prev) => {
        const exists = prev.some((item) => item.id === conn.id)
        return exists ? prev.map((item) => (item.id === conn.id ? conn : item)) : [...prev, conn]
      })
      focusConnection(conn.id)
      setRefreshSignal((value) => value + 1)
      delete dbStateRef.current[conn.id]
      setDbStates({ ...dbStateRef.current })
      if (mode === 'create') {
        openQueryTab(conn, pickDatabase(conn))
        loadDatabases(conn.id, true)
      } else {
        loadDatabases(conn.id, true)
      }
    },
    [focusConnection, loadDatabases, openQueryTab],
  )

  const confirmDelete = async () => {
    if (!deleteTarget) return
    setDeleting(true)
    try {
      await api.deleteConnection(deleteTarget.id)
      setConnections((prev) => prev.filter((conn) => conn.id !== deleteTarget.id))
      setTabs((prev) => prev.filter((tab) => tab.connectionId !== deleteTarget.id))
      delete dbStateRef.current[deleteTarget.id]
      setDbStates({ ...dbStateRef.current })
      setActiveConnId((prev) => (prev === deleteTarget.id ? null : prev))
      setActiveTabId((prev) => (tabs.find((t) => t.id === prev)?.connectionId === deleteTarget.id ? null : prev))
      toast.ok(`已删除连接「${deleteTarget.name}」`)
      setDeleteTarget(null)
    } catch (err) {
      toast.err((err as ApiError).message)
    } finally {
      setDeleting(false)
    }
  }

  /* ---------------- 拖拽 ---------------- */

  const startSidebarDrag = (event: React.PointerEvent) => {
    event.preventDefault()
    const startX = event.clientX
    const startWidth = sidebarWidth
    const onMove = (moveEvent: PointerEvent) => setSidebarWidth(clamp(startWidth + moveEvent.clientX - startX, 210, 520))
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const startEditorDrag = (event: React.PointerEvent) => {
    event.preventDefault()
    const startY = event.clientY
    const startHeight = editorHeight
    const onMove = (moveEvent: PointerEvent) => {
      setEditorHeight(clamp(startHeight + moveEvent.clientY - startY, 120, Math.max(240, window.innerHeight - 260)))
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
    document.body.style.cursor = 'row-resize'
    document.body.style.userSelect = 'none'
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  /* ---------------- 工具栏 ---------------- */

  const tabConnection = activeTab ? connections.find((conn) => conn.id === activeTab.connectionId) ?? null : null
  const tabDatabases = activeTab ? dbStates[activeTab.connectionId]?.list ?? [] : []
  const tabSchema = activeTab ? schemaMap[`${activeTab.connectionId}::${activeTab.database}`] : undefined

  /**
   * 状态栏的「库」跟当前连接走；前台标签属于别的连接时，
   * 不要把这个标签的库显示在新连接的旁边（点了侧栏新连接后尤其明显）。
   */
  const currentDatabase = activeConnection
    ? activeTab && activeTab.connectionId === activeConnection.id && activeTab.database
      ? activeTab.database
      : pickDatabase(activeConnection)
    : ''

  const lastRunInfo = (() => {
    if (!activeTab?.response) return null
    const rowsStatement = activeTab.response.statements.find((s) => s.kind === 'rows')
    if (rowsStatement) return `${rowsStatement.rowCount ?? 0} 行 · ${rowsStatement.elapsedMs}ms`
    const affected = activeTab.response.statements.reduce((sum, s) => sum + (s.affectedRows ?? 0), 0)
    return `${activeTab.response.statements.length} 条语句 · 影响 ${affected} 行 · ${activeTab.response.elapsedMs}ms`
  })()

  /** 表标签页的「数据 / 结构」切换；数据页里塞进结果头当工具栏 */
  const tableViewSwitch = activeTab?.kind === 'table' ? (
    <>
      <button
        className={`view-tab ${(activeTab.view ?? 'data') === 'data' ? 'active' : ''}`}
        onClick={() => updateTab(activeTab.id, { view: 'data' })}
      >
        <Icon name="table" size={13} />
        数据
      </button>
      <button
        className={`view-tab ${activeTab.view === 'structure' ? 'active' : ''}`}
        onClick={() => updateTab(activeTab.id, { view: 'structure' })}
      >
        <Icon name="columns" size={13} />
        结构
      </button>
    </>
  ) : null

  /**
   * 表格过滤：只接受 WHERE 后面的条件。
   * 条件写错时不替换现有数据，只把错误交给 ResultPane 的浮层显示。
   */
  const applyTableFilter = useCallback(
    (tab: QueryTab) => {
      const condition = normalizeFilterCondition(tab.filter ?? '')
      if (condition.includes(';')) {
        updateTab(tab.id, {
          filterError: '过滤条件里不要写分号。这里只填 WHERE 后面的条件，例如 id = 16112。',
        })
        return
      }
      updateTab(tab.id, { filter: condition, filterError: undefined })
      void execute({ ...tab, filter: condition }, undefined, { filterRun: true })
    },
    [execute, updateTab],
  )

  const clearTableFilter = useCallback(
    (tab: QueryTab) => {
      updateTab(tab.id, { filter: '', filterError: undefined })
      void execute({ ...tab, filter: '', filterError: undefined }, undefined, { filterRun: false })
    },
    [execute, updateTab],
  )

  /** 过滤栏字段候选：来自当前表数据结果的列元数据（列名 / 类型 / 注释） */
  const filterColumns = useMemo(() => {
    if (!activeTab || activeTab.kind !== 'table') return []
    const rowStatement = activeTab.response?.statements.find((statement) => statement.kind === 'rows')
    if (!rowStatement) return []
    const meta = rowStatement.columns ?? []
    if (meta.length) {
      return meta.map((column) => ({ name: column.name, type: column.type, comment: column.comment }))
    }
    return (rowStatement.edit?.columns ?? []).map((name) => ({ name }))
  }, [activeTab])

  /** 数据页的过滤栏：在「数据 / 结构」这一行下面单独一行 */
  const tableFilterBar =
    activeTab?.kind === 'table' && (activeTab.view ?? 'data') === 'data' ? (
      <div className="table-filter-bar">
        <span className="table-filter-label">WHERE</span>
        <TableFilterInput
          value={activeTab.filter ?? ''}
          columns={filterColumns}
          placeholder="只填 WHERE 后面的条件，例如 id = 16112 或 name like '%abc%'；按 Enter 查询"
          onChange={(value) => updateTab(activeTab.id, { filter: value, filterError: undefined })}
          onRun={() => applyTableFilter(activeTab)}
        />
        <button
          className="btn sm primary"
          onClick={() => applyTableFilter(activeTab)}
          disabled={activeTab.running}
          data-action="table-filter-run"
        >
          {activeTab.running ? <Icon name="spinner" size={13} className="spin" /> : <Icon name="play" size={12} />}
          查询
        </button>
        {activeTab.filter || activeTab.filterError ? (
          <button className="btn sm" onClick={() => clearTableFilter(activeTab)} data-action="table-filter-clear">
            清除
          </button>
        ) : null}
      </div>
    ) : null

  /** 结果区：表标签页（直接看数据）与查询标签页共用 */
  const renderResultPane = (headStart?: ReactNode, filterBar?: ReactNode) =>
    activeTab ? (
      <ResultPane
        tab={activeTab}
        headStart={headStart}
        filterBar={filterBar}
        filterError={activeTab.filterError}
        onDismissFilterError={() => updateTab(activeTab.id, { filterError: undefined })}
        onOpenValue={(payload) => setValueViewer(payload)}
        onStageEdit={
          tabConnection && !can(tabConnection, 'edit')
            ? undefined
            : (statementIndex, rowIndex, colIndex, value, original) =>
                stageEdit(activeTab.id, { statementIndex, rowIndex, colIndex, value, original })
        }
        readonlyReason={tabConnection && !can(tabConnection, 'edit') ? '当前数据库类型暂不支持编辑数据' : null}
        onDiscardEdits={() => discardEdits(activeTab.id)}
        onSaveEdits={() => saveEdits(activeTab.id)}
        pending={pendingEdits[activeTab.id] ?? []}
        pendingRows={pendingRows[activeTab.id] ?? { inserts: [], deletes: [] }}
        saving={savingEdits}
        onAddRow={(statementIndex, initial) => addPendingRow(activeTab.id, statementIndex, initial)}
        onRemoveInsert={(statementIndex, rowKey) => removePendingRow(activeTab.id, rowKey)}
        onSetRowValue={(rowKey, column, value) => setPendingRowValue(activeTab.id, rowKey, column, value)}
        onToggleDelete={(statementIndex, rowIndex) => togglePendingDelete(activeTab.id, rowIndex)}
        onRowsCopied={(target) => {
          // 目标表正开着的话重新取一次数据，马上能看到复制进去的行
          setRefreshSignal((value) => value + 1)
          const open = tabs.find(
            (item) =>
              item.kind === 'table' &&
              item.connectionId === target.connectionId &&
              item.database === target.database &&
              item.table === target.table,
          )
          if (open) void execute(open)
        }}
      />
    ) : null

  return (
    <div className="app">
      <header className="topbar">
        <button className="btn sm" onClick={() => setDialog({ mode: 'create' })}>
          <Icon name="plus" size={13} />
          新建连接
        </button>
        <button
          className="btn sm"
          data-action="open-convert"
          onClick={() => setConvertOpen(true)}
          title="把 Excel / CSV / JSON 转成 SQL、CSV、JSON 或 Excel；也可以直接导入已有表"
        >
          <Icon name="upload" size={13} />
          导入转换
        </button>
        <button
          className="btn sm"
          disabled={!activeConnection || !can(activeConnection, 'users')}
          onClick={() => activeConnection && setUserManagerConn(activeConnection)}
          title={
            activeConnection && !can(activeConnection, 'users')
              ? '当前数据库类型暂不支持用户管理'
              : '管理数据库用户：账号、密码、服务器权限、库级权限'
          }
          data-action="open-user-manager"
        >
          <Icon name="eye" size={13} />
          用户管理
        </button>
        <div className="topbar-divider" />
        <button
          className="btn sm"
          onClick={() => openToolTab('history', activeConnection, activeConnection ? pickDatabase(activeConnection) : '')}
          title="查看执行过的 SQL，支持时间与增删改查筛选"
          data-action="open-history"
        >
          <Icon name="terminal" size={13} />
          SQL 历史
        </button>
        <button
          className="btn sm"
          onClick={() => openToolTab('audit', activeConnection, activeConnection ? pickDatabase(activeConnection) : '')}
          title="谁改了哪张表：记录增删改与删除对象操作"
          data-action="open-audit"
        >
          <Icon name="warning" size={13} />
          操作审计
        </button>
        <button
          className="btn sm"
          disabled={!activeConnection || (!can(activeConnection, 'diagnose') && !can(activeConnection, 'rollback'))}
          onClick={() => openToolTab('diagnose', activeConnection, activeConnection ? pickDatabase(activeConnection) : '')}
          title={
            activeConnection && !can(activeConnection, 'diagnose') && !can(activeConnection, 'rollback')
              ? '当前数据库类型暂不支持诊断 / 自动回滚'
              : '慢 SQL、锁与长事务、自动回滚'
          }
          data-action="open-diagnose"
        >
          <Icon name="lock" size={13} />
          诊断
        </button>
        <button
          className="btn sm"
          disabled={!activeConnection && !treeSelection}
          onClick={createQueryTab}
          data-action="new-query"
        >
          <Icon name="terminal" size={13} />
          新建查询
        </button>

        <div className="topbar-spacer" />

        <div className="topbar-hint">
          <span className="kbd-hint">Ctrl</span> + <span className="kbd-hint">Enter</span> 执行当前编辑器
        </div>
      </header>

      <div className="body">
        <Sidebar
          drivers={drivers}
          width={sidebarWidth}
          connections={connections}
          loading={loadingConnections}
          activeConnId={activeConnId ?? activeTab?.connectionId ?? null}
          dbStates={dbStates}
          refreshSignal={refreshSignal}
          onLoadDatabases={loadDatabases}
          onActivate={(conn) => {
            handleActivate(conn)
            // 当已经有别的连接的表/查询标签页时，activeConnId prop 会被标签页覆盖，
            // Sidebar 里那个「按 activeConnId 自动加载库」的 effect 不会触发；这里显式补一次
            loadDatabases(conn.id)
          }}
          onNewConnection={() => setDialog({ mode: 'create' })}
          onReloadConnections={() => {
            setRefreshSignal((value) => value + 1)
            void loadConnections()
          }}
          onEditConnection={(conn) => setDialog({ mode: 'edit', conn })}
          onDeleteConnection={(conn) => setDeleteTarget(conn)}
          onOpenTable={openTableTab}
          onOpenTableStructure={(conn, database, table) => openTableTab(conn, database, table, 'structure')}
          onDesignTable={(conn, database, table) =>
            setDesigner({
              mode: table ? 'alter' : 'create',
              conn,
              database,
              schema: table?.schema,
              table: table?.name,
            })
          }
          onDesignIndex={(conn, database, table, indexName) =>
            setIndexDesigner({
              conn,
              database,
              schema: table.schema,
              table: table.name,
              indexName,
            })
          }
          onCopyTable={(conn, database, table) =>
            setCopyTarget({ conn, database, schema: table.schema, table: table.name })
          }
          onExportTable={(conn, database, table, rowCount) =>
            setExportTarget({ conn, database, schema: table.schema, table: table.name, rowCount })
          }
          onImportTable={(conn, database, table, columns) =>
            setImportTarget({ conn, database, schema: table.schema, table: table.name, columns })
          }
          onNewObject={(conn, database, schema, kind) => newObject(conn, database, schema, kind)}
          onEditObject={(conn, database, payload) => void editObject(conn, database, payload)}
          onDropObject={(conn, database, payload) =>
            setDropTarget({ conn, database, ...payload })
          }
          onTruncateTable={(conn, database, payload) =>
            setTruncateTarget({ conn, database, name: payload.name, schema: payload.schema, rows: payload.rows })
          }
          onTreeSelection={setTreeSelection}
          onTablesLoaded={handleTablesLoaded}
          onColumnsLoaded={handleColumnsLoaded}
          onCreateDatabase={(conn) => setDbDialog({ mode: 'create', conn })}
          onDropDatabase={(conn, database) => setDbDialog({ mode: 'drop', conn, database })}
          onExportDatabase={(conn, database) => {
            setDbExportTarget({ conn, database })
          }}
          onImportDatabase={(conn, database) => setDbImportTarget({ conn, database })}
          onManageUsers={(conn) => setUserManagerConn(conn)}
          canUse={can}
        />

        <div className="splitter" onPointerDown={startSidebarDrag} />

        <section className="workspace">
          <div className="tabbar">
            <div className="tabbar-scroll" ref={tabbarScrollRef}>
              {tabs.map((tab) => (
                <div
                  key={tab.id}
                  className={`tab ${tab.id === activeTabId ? 'active' : ''} ${
                    dragTabId === tab.id ? 'dragging' : ''
                  }`}
                  onClick={() => {
                    // 拖动刚结束时不要顺带把这次点击当成切标签
                    if (dragTabRef.current) return
                    setActiveTabId(tab.id)
                    focusConnection(tab.connectionId)
                  }}
                  onAuxClick={(event) => {
                    if (event.button === 1) closeTab(tab.id)
                  }}
                  onPointerDown={(event) => {
                    if (event.button !== 0) return
                    // 按下后超过 4px 才算拖动，避免影响普通点击
                    const startX = event.clientX
                    const startY = event.clientY
                    const id = tab.id
                    let started = false

                    const onMove = (moveEvent: PointerEvent) => {
                      if (!started) {
                        if (
                          Math.abs(moveEvent.clientX - startX) < 4 &&
                          Math.abs(moveEvent.clientY - startY) < 4
                        ) {
                          return
                        }
                        started = true
                        dragTabRef.current = id
                        setDragTabId(id)
                        document.body.classList.add('tab-dragging')
                      }
                      // 找到指针下方的标签，实时换位
                      const el = document.elementFromPoint(moveEvent.clientX, moveEvent.clientY)
                      const target = el?.closest('.tab') as HTMLElement | null
                      const targetId = target?.dataset.tabId
                      if (targetId && targetId !== dragTabRef.current) {
                        moveTab(dragTabRef.current!, targetId)
                      }
                      moveEvent.preventDefault()
                    }

                    const onUp = () => {
                      window.removeEventListener('pointermove', onMove)
                      window.removeEventListener('pointerup', onUp)
                      window.removeEventListener('pointercancel', onUp)
                      document.body.classList.remove('tab-dragging')
                      if (started) {
                        // 让紧随其后的 click 被忽略
                        setTimeout(() => {
                          dragTabRef.current = null
                          setDragTabId(null)
                        }, 0)
                      }
                    }

                    window.addEventListener('pointermove', onMove)
                    window.addEventListener('pointerup', onUp)
                    window.addEventListener('pointercancel', onUp)
                  }}
                  data-tab-id={tab.id}
                  title={
                    tab.kind === 'table'
                      ? `${tab.schema ? `${tab.schema}.` : ''}${tab.table ?? tab.title}${tab.database ? ` · ${tab.database}` : ''}`
                      : tab.sql
                        ? tab.sql.slice(0, 300)
                        : tab.title
                  }
                >
                  {tab.running ? <span className="tab-running" /> : <Icon name={tab.kind === 'table' ? 'table' : 'terminal'} size={12} />}
                  <span className="tab-title">{tab.title}</span>
                  <button
                    className="tab-close"
                    onClick={(event) => {
                      event.stopPropagation()
                      closeTab(tab.id)
                    }}
                    aria-label="关闭标签"
                  >
                    <Icon name="close" size={11} />
                  </button>
                </div>
              ))}
            </div>

            <div className="tabbar-actions">
              <button
                className="tab-plus"
                onClick={createQueryTab}
                disabled={!activeConnection && !treeSelection}
                title="新建查询"
              >
                <Icon name="plus" size={14} />
              </button>
              {tabOverflow ? (
                <>
                  <button
                    className="tabbar-action tabbar-scroll-button"
                    onClick={() => tabbarScrollRef.current?.scrollBy({ left: -280, behavior: 'smooth' })}
                    title="向左浏览标签"
                    aria-label="向左浏览标签"
                    data-action="scroll-tabs-left"
                  >
                    <Icon name="chevron-right" size={13} className="tabbar-chevron-left" />
                  </button>
                  <button
                    className="tabbar-action"
                    onClick={(event) => {
                      const rect = event.currentTarget.getBoundingClientRect()
                      setTabMenu({ x: rect.left - 220, y: rect.bottom + 2 })
                    }}
                    title="显示全部标签"
                    aria-label="显示全部标签"
                    data-action="tab-overflow-picker"
                  >
                    <Icon name="more" size={15} />
                  </button>
                  <button
                    className="tabbar-action tabbar-scroll-button"
                    onClick={() => tabbarScrollRef.current?.scrollBy({ left: 280, behavior: 'smooth' })}
                    title="向右浏览标签"
                    aria-label="向右浏览标签"
                    data-action="scroll-tabs-right"
                  >
                    <Icon name="chevron-right" size={13} />
                  </button>
                </>
              ) : null}
              <button
                className="tabbar-action refresh"
                onClick={() => activeTab && refreshActive(activeTab)}
                disabled={!activeTab || activeTab.running || activeTab.kind === 'tool'}
                title={activeTab?.kind === 'table' ? '刷新表数据' : '重新执行当前查询'}
                data-action="refresh-active"
              >
                <Icon
                  name={activeTab?.running ? 'spinner' : 'refresh'}
                  size={13}
                  className={activeTab?.running ? 'spin' : ''}
                />
              </button>
              <button
                className="tabbar-action"
                onClick={closeAllTabs}
                disabled={tabs.length === 0}
                title="关闭全部标签"
                data-action="close-all-tabs"
              >
                <Icon name="close" size={13} />
              </button>
            </div>
          </div>

          {tabMenu ? (
            <Menu
              x={tabMenu.x}
              y={tabMenu.y}
              minWidth={240}
              onClose={() => setTabMenu(null)}
              items={tabs.map((tab) => ({
                label: `${tab.id === activeTabId ? '● ' : ''}${tab.title}`,
                icon: tab.kind === 'table' ? 'table' : tab.kind === 'tool' ? 'schema' : 'terminal',
                onClick: () => {
                  setActiveTabId(tab.id)
                  focusConnection(tab.connectionId)
                },
              }))}
            />
          ) : null}

          {activeTab ? (
            <>
              {activeTab.kind === 'table' && activeTab.view === 'structure' ? (
                <div className="view-switch">
                  {tableViewSwitch}
                  <div className="toolbar-spacer" />
                  <span className="toolbar-meta">
                    {activeTab.schema ? `${activeTab.schema}.` : ''}
                    {activeTab.table}
                    {activeTab.database ? ` · ${activeTab.database}` : ''}
                  </span>
                </div>
              ) : null}

              {activeTab.kind === 'table' && activeTab.view === 'structure' ? (
                <StructurePanel
                  connectionId={activeTab.connectionId}
                  database={activeTab.database}
                  schema={activeTab.schema || activeTab.database}
                  table={activeTab.table || activeTab.title}
                  driver={tabConnection?.driver ?? 'mysql'}
                  readOnly={tabConnection ? !can(tabConnection, 'ddl') : false}
                  indexReadOnly={tabConnection ? !can(tabConnection, 'index') : false}
                  onDesignIndex={(indexName) => {
                    if (!tabConnection) return
                    setIndexDesigner({
                      conn: tabConnection,
                      database: activeTab.database,
                      schema: activeTab.schema || activeTab.database,
                      table: activeTab.table || activeTab.title,
                      indexName,
                    })
                  }}
                />
              ) : activeTab.kind === 'tool' ? (
                <div className="tool-host">
                  {activeTab.tool === 'history' ? (
                    <HistoryPanel
                      connectionId={activeTab.connectionId || undefined}
                      connectionName={tabConnection?.name}
                      onLoadSql={(sql, database) => {
                        const conn = tabConnection ?? activeConnection
                        if (conn) {
                          openQueryTab(conn, database || activeTab.database, sql, '来自历史')
                        }
                      }}
                    />
                  ) : null}
                  {activeTab.tool === 'audit' ? (
                    <AuditPanel
                      connectionId={activeTab.connectionId || undefined}
                      connectionName={tabConnection?.name}
                      onLoadSql={(sql) => {
                        const conn = tabConnection ?? activeConnection
                        if (conn) openQueryTab(conn, activeTab.database, sql, '审计还原')
                      }}
                    />
                  ) : null}
                  {activeTab.tool === 'diagnose' && tabConnection ? (
                    <DiagnosePanel
                      conn={tabConnection}
                      database={activeTab.database}
                      canBinlog={can(tabConnection, 'binlog')}
                      canRollback={can(tabConnection, 'rollback')}
                      canDiagnose={can(tabConnection, 'diagnose')}
                      onLoadSql={(sql, database) => {
                        const conn = tabConnection ?? activeConnection
                        if (conn) openQueryTab(conn, database || activeTab.database, sql, '诊断载入')
                      }}
                    />
                  ) : null}
                </div>
              ) : activeTab.kind === 'table' ? (
                // 表标签页只看数据：不显示 SQL 编辑器，也不显示预览 SQL
                renderResultPane(tableViewSwitch, tableFilterBar)
              ) : (
                <>
                  <div className="editor-pane" style={{ height: editorHeight }}>
                    <div className="editor-toolbar">
                      <select
                        className="context-select"
                        value={activeTab.connectionId}
                    onChange={(event) => {
                      const conn = connections.find((item) => item.id === event.target.value)
                      if (!conn) return
                      focusConnection(conn.id)
                      loadDatabases(conn.id)
                      updateTab(activeTab.id, {
                        connectionId: conn.id,
                        database: defaultDatabaseOf(conn),
                        response: undefined,
                        error: undefined,
                      })
                    }}
                    title="切换连接"
                  >
                    {connections.map((conn) => (
                      <option key={conn.id} value={conn.id}>
                        {conn.name}
                      </option>
                    ))}
                  </select>

                  <select
                    className="context-select"
                    value={activeTab.database}
                    onChange={(event) => updateTab(activeTab.id, { database: event.target.value, response: undefined, error: undefined })}
                    title="切换数据库"
                  >
                    <option value="">（未选库）</option>
                    {tabDatabases.map((database) => (
                      <option key={database.name} value={database.name}>
                        {database.name}
                      </option>
                    ))}
                  </select>

                  <div className="toolbar-sep" />

                  <button
                    className="btn primary sm"
                    onClick={() => {
                      // 和 Ctrl+Enter 一致：有选区只跑选区
                      if (editorRunRef.current) editorRunRef.current()
                      else void execute(activeTab)
                    }}
                    disabled={activeTab.running}
                  >
                    {activeTab.running ? <Icon name="spinner" size={13} className="spin" /> : <Icon name="play" size={12} />}
                    {activeTab.running ? '执行中' : '运行'}
                    <span className="kbd">Ctrl+↵</span>
                  </button>

                  <button
                    className="btn sm"
                    onClick={() => {
                      // 分析选区优先，否则整段；只对单条 SELECT 有意义
                      const text = (editorSelectionRef.current?.() ?? '').trim() || String(activeTab.sql || '').trim()
                      if (!text) {
                        toast.err('请先写一条 SELECT 语句')
                        return
                      }
                      setAnalyzeTarget({
                        conn: tabConnection ?? activeConnection!,
                        database: activeTab.database,
                        sql: text,
                      })
                    }}
                    disabled={
                      activeTab.running ||
                      !(tabConnection ?? activeConnection) ||
                      !can(tabConnection ?? activeConnection, 'diagnose')
                    }
                    title={
                      (tabConnection ?? activeConnection) && !can(tabConnection ?? activeConnection, 'diagnose')
                        ? '当前数据库类型暂不支持执行计划分析'
                        : '查看执行计划：是否走索引、有没有全表扫描'
                    }
                    data-action="analyze-sql"
                  >
                    <Icon name="schema" size={12} />
                    分析
                  </button>

                  <button
                    className="btn sm"
                    onClick={() => {
                      if (!String(activeTab.sql || '').trim()) {
                        toast.err('请先写一条 SQL 再保存')
                        return
                      }
                      setSaveQueryTarget({ tabId: activeTab.id, sql: activeTab.sql })
                    }}
                    disabled={!String(activeTab.sql || '').trim()}
                    title="把当前 SQL 保存起来，以后可从「已保存查询」直接载入"
                    data-action="save-query"
                  >
                    <Icon name="save" size={12} />
                    保存查询
                  </button>

                  <button
                    className="btn sm"
                    onClick={() => setSavedQueriesOpen(true)}
                    title="查看并选择已保存的查询，载入当前 SQL 编辑器"
                    data-action="open-saved-queries"
                  >
                    <Icon name="code" size={12} />
                    已保存查询
                  </button>

                  <button
                    className={`btn sm ghost-toggle ${activeTab.stopOnError ? 'off' : ''}`}
                    onClick={() => updateTab(activeTab.id, { stopOnError: !activeTab.stopOnError })}
                    title={
                      activeTab.stopOnError
                        ? '当前：遇到错误就停止，后面的语句不再执行。点击改为「遇错继续」'
                        : '当前：遇到错误继续执行后面的语句，失败的会汇总到「失败」页。点击改为「遇错停止」'
                    }
                    data-action="toggle-stop-on-error"
                  >
                    <Icon name={activeTab.stopOnError ? 'warning' : 'check'} size={12} />
                    {activeTab.stopOnError ? '遇错停止' : '遇错继续'}
                  </button>

                  <button
                    className={`btn sm ghost-toggle ${activeTab.wrapTransaction ? 'on' : ''}`}
                    onClick={() => updateTab(activeTab.id, { wrapTransaction: !activeTab.wrapTransaction })}
                    title={
                      activeTab.wrapTransaction
                        ? '当前：整个脚本包在一个事务里，任何一条失败都会全部回滚。点击关闭'
                        : '当前：逐条自动提交，失败前的修改已生效。点击改为「整体事务」'
                    }
                    data-action="toggle-transaction"
                  >
                    <Icon name="database" size={12} />
                    {activeTab.wrapTransaction ? '整体事务' : '自动提交'}
                  </button>

                  <div className="toolbar-spacer" />

                  {tabConnection ? (
                    <span className="toolbar-meta">
                      {drivers.find((driver) => driver.id === tabConnection.driver)?.label ??
                        (tabConnection.driver === 'postgres' ? 'PostgreSQL' : 'MySQL')}{' '}
                      · {tabConnection.host}:{tabConnection.port}
                      {activeTab.database ? ` · ${activeTab.database}` : ''}
                    </span>
                  ) : null}
                </div>

                <SqlEditor
                  key={`${activeTab.id}-${tabConnection?.driver ?? 'mysql'}`}
                  value={activeTab.sql}
                  driver={tabConnection?.driver ?? 'mysql'}
                  schema={tabSchema}
                  onChange={(value) => updateTab(activeTab.id, { sql: value })}
                  onRun={(value) => void execute(activeTab, value)}
                  runHandleRef={editorRunRef}
                  selectionRef={editorSelectionRef}
                />
              </div>

              <div className="splitter-h" onPointerDown={startEditorDrag} />

                  {renderResultPane()}
                </>
              )}
            </>
          ) : (
            <div className="placeholder" style={{ position: 'relative', flex: 1 }}>
              <div className="placeholder-mark">
                <Icon name="dbshell" size={54} strokeWidth={0.9} />
              </div>
              <div className="big" style={{ fontSize: 17 }}>开始在左侧选择数据库</div>
              <div>
                {connections.length === 0
                  ? '先新建一个连接，填好主机、用户名和密码即可接入 MySQL / PostgreSQL'
                  : '展开连接 → 选择数据库 → 点击表名查看数据，或新建查询写 SQL'}
              </div>
              <div style={{ display: 'flex', gap: 8, justifyContent: 'center', marginTop: 14 }}>
                {connections.length === 0 ? (
                  <button className="btn primary" onClick={() => setDialog({ mode: 'create' })}>
                    <Icon name="plus" size={14} />
                    新建连接
                  </button>
                ) : (
                  <button className="btn primary" onClick={createQueryTab}>
                    <Icon name="terminal" size={14} />
                    新建查询
                  </button>
                )}
              </div>
            </div>
          )}
        </section>
      </div>

      <footer className="statusbar">
        <span className={`dot ${activeConnection ? 'ok' : ''}`} />
        <span>{activeConnection ? <strong>{activeConnection.name}</strong> : '未连接'}</span>
        {currentDatabase ? <span>库 <strong>{currentDatabase}</strong></span> : null}
        {activeTab ? <span>{tabs.length} 个标签 · {activeTab.running ? '执行中…' : '就绪'}</span> : null}
        <span className="grow" />
        {lastRunInfo ? <span>{lastRunInfo}</span> : null}
        <span>Ctrl+Enter 执行</span>
      </footer>

      {dbDialog ? (
        <DatabaseDialog
          mode={dbDialog.mode}
          conn={dbDialog.conn}
          database={dbDialog.mode === 'drop' ? dbDialog.database : undefined}
          onClose={() => setDbDialog(null)}
          onDone={() => {
            void loadDatabases(dbDialog.conn.id, true)
          }}
        />
      ) : null}

      {dbImportTarget ? (
        <ImportDatabaseDialog
          conn={dbImportTarget.conn}
          database={dbImportTarget.database}
          onClose={() => setDbImportTarget(null)}
          onDone={() => {
            // SQL 脚本可能建表/删表：侧栏树与搜索结果一起刷新
            setRefreshSignal((value) => value + 1)
            void loadDatabases(dbImportTarget.conn.id, true)
          }}
        />
      ) : null}

      {dbExportTarget ? (
        <ExportDatabaseDialog
          conn={dbExportTarget.conn}
          database={dbExportTarget.database}
          onClose={() => setDbExportTarget(null)}
        />
      ) : null}

      {userManagerConn ? (
        <UserManager conn={userManagerConn} onClose={() => setUserManagerConn(null)} />
      ) : null}

      {saveQueryTarget ? (
        <SaveQueryDialog
          sql={saveQueryTarget.sql}
          onClose={() => setSaveQueryTarget(null)}
          onSaved={(query) => {
            updateTab(saveQueryTarget.tabId, { title: query.name })
            setSaveQueryTarget(null)
            toast.ok(`已保存查询「${query.name}」`)
          }}
        />
      ) : null}

      {savedQueriesOpen ? (
        <SavedQueriesDialog
          onClose={() => setSavedQueriesOpen(false)}
          onLoad={(query) => {
            if (!activeTab || activeTab.kind !== 'query') {
              toast.err('请先打开一个查询标签页')
              return
            }
            updateTab(activeTab.id, { sql: query.sql, title: query.name, error: undefined })
            setSavedQueriesOpen(false)
            toast.ok(`已载入已保存查询「${query.name}」`)
          }}
        />
      ) : null}

      {settingsOpen ? <SettingsDialog onClose={() => setSettingsOpen(false)} /> : null}

      {aboutOpen ? <AboutDialog onClose={() => setAboutOpen(false)} /> : null}

      {updateState && updateState.phase !== 'idle' && desktopUpdates() ? (
        <UpdateDialog
          state={updateState}
          api={desktopUpdates()!}
          onClose={() => {
            const bridge = desktopUpdates()
            if (bridge) void bridge.close()
          }}
        />
      ) : null}

      {analyzeTarget ? (
        <AnalyzeDialog
          conn={analyzeTarget.conn}
          database={analyzeTarget.database}
          sql={analyzeTarget.sql}
          onClose={() => setAnalyzeTarget(null)}
        />
      ) : null}

      {truncateTarget ? (
        <Modal
          title="清空表"
          size="sm"
          onClose={() => (truncating ? undefined : setTruncateTarget(null))}
          footer={
            <>
              <div style={{ flex: 1 }} />
              <button className="btn sm" onClick={() => setTruncateTarget(null)} disabled={truncating}>
                取消
              </button>
              <button className="btn sm danger" onClick={confirmTruncate} disabled={truncating}>
                {truncating ? <Icon name="spinner" size={13} className="spin" /> : <Icon name="trash" size={13} />}
                确认清空
              </button>
            </>
          }
        >
          <div style={{ fontSize: 13, lineHeight: 1.7 }}>
            确定要清空 <strong className="mono">{truncateTarget.name}</strong> 吗？
            {truncateTarget.rows ? (
              <span className="dim">（约 {truncateTarget.rows.toLocaleString()} 行）</span>
            ) : null}
            <div className="designer-hint" style={{ marginTop: 8 }}>
              会执行 <span className="mono">TRUNCATE TABLE</span>：删除所有行，
              <strong>不可回滚</strong>，表结构保留；触发器通常不会被触发。
            </div>

            {truncateTarget.conn.driver === 'postgres' ? (
              <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={truncateOpts.restartIdentity}
                    onChange={(event) => setTruncateOpts((prev) => ({ ...prev, restartIdentity: event.target.checked }))}
                  />
                  同时重置自增序列（RESTART IDENTITY）
                </label>
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={truncateOpts.cascade}
                    onChange={(event) => setTruncateOpts((prev) => ({ ...prev, cascade: event.target.checked }))}
                  />
                  级联清空引用它的表（CASCADE）——有外键时不开会报错
                </label>
              </div>
            ) : (
              <div className="designer-hint" style={{ marginTop: 6 }}>
                MySQL 的 TRUNCATE 会同时把 AUTO_INCREMENT 归 1。
              </div>
            )}
          </div>
        </Modal>
      ) : null}

      {dropTarget ? (
        <Modal
          title={`删除${dropTarget.type === 'table' ? '表' : dropTarget.type === 'view' ? '视图' : dropTarget.type === 'trigger' ? '触发器' : '函数/存储过程'}`}
          size="sm"
          onClose={() => (dropping ? undefined : setDropTarget(null))}
          footer={
            <>
              <div style={{ flex: 1 }} />
              <button className="btn sm" onClick={() => setDropTarget(null)} disabled={dropping}>
                取消
              </button>
              <button className="btn sm danger" onClick={confirmDrop} disabled={dropping}>
                {dropping ? <Icon name="spinner" size={13} className="spin" /> : <Icon name="trash" size={13} />}
                确认删除
              </button>
            </>
          }
        >
          <div style={{ fontSize: 13, lineHeight: 1.7 }}>
            确定要删除 <strong className="mono">{dropTarget.name}</strong> 吗？
            <div className="designer-hint" style={{ marginTop: 8 }}>
              会执行 <span className="mono">
                DROP {dropTarget.type === 'table' ? 'TABLE' : dropTarget.type === 'view' ? 'VIEW' : dropTarget.type === 'trigger' ? 'TRIGGER' : String(dropTarget.routineType || 'function').toUpperCase()}
              </span>
              ，操作不可撤销。
            </div>
          </div>
        </Modal>
      ) : null}

      {designer ? (
        <TableDesigner
          mode={designer.mode}
          connectionId={designer.conn.id}
          driver={designer.conn.driver}
          database={designer.database}
          schema={designer.schema}
          table={designer.table}
          onClose={() => setDesigner(null)}
          onDone={() => {
            setRefreshSignal((value) => value + 1)
            void loadDatabases(designer.conn.id, true)
          }}
        />
      ) : null}

      {indexDesigner ? (
        <IndexDesigner
          connectionId={indexDesigner.conn.id}
          database={indexDesigner.database}
          schema={indexDesigner.schema}
          table={indexDesigner.table}
          initialIndex={indexDesigner.indexName}
          onClose={() => setIndexDesigner(null)}
          onSaved={() => {
            setRefreshSignal((value) => value + 1)
          }}
        />
      ) : null}

      {copyTarget ? (
        <CopyTableDialog
          conn={copyTarget.conn}
          database={copyTarget.database}
          schema={copyTarget.schema}
          table={copyTarget.table}
          onClose={() => setCopyTarget(null)}
          onDone={() => {
            setRefreshSignal((value) => value + 1)
            void loadDatabases(copyTarget.conn.id, true)
          }}
        />
      ) : null}

      {exportTarget ? (
        <ExportDialog
          conn={exportTarget.conn}
          database={exportTarget.database}
          schema={exportTarget.schema}
          table={exportTarget.table}
          rowCount={exportTarget.rowCount}
          onClose={() => setExportTarget(null)}
        />
      ) : null}

      {importTarget ? (
        <ImportDialog
          conn={importTarget.conn}
          database={importTarget.database}
          schema={importTarget.schema}
          table={importTarget.table}
          tableColumns={importTarget.columns}
          onClose={() => setImportTarget(null)}
          onDone={() => {
            const tab = tabs.find(
              (item) => item.kind === 'table' && item.table === importTarget.table && item.database === importTarget.database,
            )
            if (tab) void execute(tab)
          }}
        />
      ) : null}

      {convertOpen ? (
        <ConvertDialog
          connections={connections}
          activeConnectionId={activeConnection?.id ?? null}
          onClose={() => setConvertOpen(false)}
          onImported={(target) => {
            const tab = tabs.find(
              (item) =>
                item.kind === 'table' &&
                item.connectionId === target.connectionId &&
                item.database === target.database &&
                item.table === target.table,
            )
            if (tab) void execute(tab)
          }}
        />
      ) : null}

      {dialog ? (
        <ConnectionDialog
          mode={dialog.mode}
          initial={dialog.conn ?? null}
          drivers={drivers}
          defaultDriver={dialog.conn?.driver ?? drivers[0]?.id ?? 'mysql'}
          onClose={() => setDialog(null)}
          onSaved={handleSaved}
          onDriversChanged={refreshDrivers}
        />
      ) : null}

      {deleteTarget ? (
        <Modal
          title="删除连接"
          size="sm"
          onClose={() => (deleting ? undefined : setDeleteTarget(null))}
          footer={
            <>
              <div className="grow" />
              <button className="btn" onClick={() => setDeleteTarget(null)} disabled={deleting}>
                取消
              </button>
              <button className="btn danger" onClick={() => void confirmDelete()} disabled={deleting}>
                {deleting ? <Icon name="spinner" size={13} className="spin" /> : <Icon name="trash" size={13} />}
                确认删除
              </button>
            </>
          }
        >
          <div className="confirm-text">
            确定删除连接 <strong>{deleteTarget.name}</strong>？
            <br />
            只会删除本机保存的连接信息，不会动数据库里的任何数据。
          </div>
        </Modal>
      ) : null}

      {valueViewer ? (
        <Modal
          title={`${valueViewer.column.name}`}
          subtitle={`第 ${valueViewer.rowIndex + 1} 行 · ${valueViewer.column.type}`}
          size="lg"
          onClose={() => setValueViewer(null)}
          footer={
            <>
              <div className="grow" />
              <button
                className="btn sm"
                onClick={() => {
                  const text =
                    valueViewer.value === null || valueViewer.value === undefined
                      ? ''
                      : typeof valueViewer.value === 'string'
                        ? valueViewer.value
                        : String(valueViewer.value)
                  void navigator.clipboard.writeText(text)
                  toast.ok('已复制到剪贴板')
                }}
              >
                <Icon name="copy" size={13} />
                复制
              </button>
              <button className="btn primary sm" onClick={() => setValueViewer(null)}>
                关闭
              </button>
            </>
          }
        >
          <div className="value-viewer">
            {valueViewer.value === null || valueViewer.value === undefined
              ? 'NULL'
              : typeof valueViewer.value === 'string'
                ? valueViewer.value
                : JSON.stringify(valueViewer.value, null, 2)}
          </div>
        </Modal>
      ) : null}
    </div>
  )
}
