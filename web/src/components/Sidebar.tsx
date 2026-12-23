import { useCallback, useEffect, useState } from 'react'
import type { ColumnInfo, Connection, DatabaseInfo, DriverMeta, RoutineInfo, SearchResultItem, TableInfo, TriggerInfo } from '../types'
import { api, ApiError } from '../api'
import { Icon } from './Icon'
import { TableSubTree } from './TableSubTree'
import type { IconName } from './Icon'
import { Menu } from './Menu'
import type { MenuItem } from './Menu'
import { useToast } from './Toast'
import {
  loadViewAnnotations,
  readViewAnnotation,
  viewAnnotationKey,
  VIEW_ANNOTATIONS_EVENT,
} from '../view-annotations'
import {
  buildConnectionMenu,
  buildDatabaseMenu,
  databaseNoun,
  type ConnectionMenuAction,
  type DatabaseMenuAction,
} from '../driver-menus'

export interface DbLoadState {
  status: 'idle' | 'loading' | 'ready' | 'error'
  error?: string
  list?: DatabaseInfo[]
  serverVersion?: string | null
}

type CategoryKind = 'tables' | 'views' | 'routines' | 'triggers'

const CATEGORIES: Record<CategoryKind, { label: string; icon: IconName; empty: string }> = {
  tables: { label: '表', icon: 'table', empty: '没有表' },
  views: { label: '视图', icon: 'view', empty: '没有视图' },
  routines: { label: '函数', icon: 'fn', empty: '没有函数或存储过程' },
  triggers: { label: '触发器', icon: 'trigger', empty: '没有触发器' },
}

interface Props {
  width: number
  connections: Connection[]
  loading: boolean
  activeConnId: string | null
  dbStates: Record<string, DbLoadState>
  refreshSignal: number
  onLoadDatabases: (connId: string, force?: boolean) => void
  onActivate: (conn: Connection) => void
  onNewConnection: () => void
  onReloadConnections: () => void
  onEditConnection: (conn: Connection) => void
  onDeleteConnection: (conn: Connection) => void
  onOpenTable: (conn: Connection, database: string, table: TableInfo) => void
  onOpenTableStructure: (conn: Connection, database: string, table: TableInfo) => void
  onDesignTable: (conn: Connection, database: string, table?: TableInfo) => void
  /** 双击索引：打开索引设计器 */
  onDesignIndex?: (conn: Connection, database: string, table: TableInfo, indexName?: string) => void
  onCopyTable: (conn: Connection, database: string, table: TableInfo) => void
  onExportTable: (conn: Connection, database: string, table: TableInfo, rowCount?: number) => void
  onImportTable: (conn: Connection, database: string, table: TableInfo, columns: ColumnInfo[]) => void
  /** 新建视图/函数/触发器：给一份骨架 SQL 让用户在编辑器里改 */
  onNewObject: (conn: Connection, database: string, schema: string, kind: CategoryKind) => void
  /** 把对象定义载入编辑器 */
  onEditObject: (conn: Connection, database: string, payload: { type: string; name: string; schema?: string; table?: string; routineType?: string }) => void
  /** 删除对象（表/视图/函数/触发器） */
  onDropObject: (conn: Connection, database: string, payload: { type: string; name: string; schema?: string; table?: string; routineType?: string }) => void
  /** 侧栏里选中了某个库或某张表（用于「新建查询」时推断默认库） */
  onTreeSelection?: (selection: { connId: string; database: string; table?: string }) => void
  /** 清空表（TRUNCATE） */
  onTruncateTable: (conn: Connection, database: string, payload: { name: string; schema?: string; rows?: number }) => void
  onTablesLoaded: (connId: string, database: string, tables: TableInfo[]) => void
  onColumnsLoaded: (connId: string, database: string, schema: string, table: string, columns: ColumnInfo[]) => void
  /** 新建数据库 */
  onCreateDatabase: (conn: Connection) => void
  /** 删除数据库 */
  onDropDatabase: (conn: Connection, database: string) => void
  /** 整库导出为 SQL 脚本 */
  onExportDatabase: (conn: Connection, database: string) => void
  /** 整库导入 SQL 脚本 */
  onImportDatabase: (conn: Connection, database: string) => void
  /** 用户管理 */
  onManageUsers: (conn: Connection) => void
  /** 驱动 meta：菜单项与「数据库 / 模式」称呼按它生成 */
  drivers: DriverMeta[]
  /** 当前驱动能力：不支持的操作在菜单里禁用（缺省视为都支持，兼容旧数据） */
  canUse?: (conn: Connection, capability: string) => boolean
}

interface LoadState<T> {
  status: 'loading' | 'ready' | 'error'
  error?: string
  list?: T[]
}

const SYSTEM_SCHEMAS = ['information_schema', 'performance_schema', 'mysql', 'sys', 'postgres']

/** 侧栏连接徽标 / 类型名（未列出的驱动退回前两位字母） */
const DRIVER_CODES: Record<string, string> = {
  mysql: 'MY',
  mariadb: 'MA',
  tidb: 'Ti',
  postgres: 'PG',
  mssql: 'MS',
  oracle: 'OR',
  sqlite: 'SQ',
  dameng: 'DM',
}

const DRIVER_LABELS: Record<string, string> = {
  mysql: 'MySQL',
  mariadb: 'MariaDB',
  tidb: 'TiDB',
  postgres: 'PostgreSQL',
  mssql: 'SQL Server',
  oracle: 'Oracle',
  sqlite: 'SQLite',
  dameng: '达梦 DM8',
}

function compactNumber(value?: number) {
  if (value == null || !Number.isFinite(value)) return null
  if (value < 1000) return String(value)
  if (value < 1_000_000) return `${(value / 1000).toFixed(value < 10_000 ? 1 : 0)}k`
  return `${(value / 1_000_000).toFixed(1)}M`
}

function formatBytes(value?: number) {
  if (value == null || !Number.isFinite(value) || value <= 0) return null
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let size = value
  let unit = 0
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024
    unit += 1
  }
  return `${size.toFixed(size >= 10 || unit === 0 ? 0 : 1)} ${units[unit]}`
}

/** PostgreSQL 的 server_version 可能带 "16.2 (Debian ...)" 这类后缀，只留前面的版本号 */
function shortVersion(version: string) {
  const first = version.trim().split(/\s+/)[0] ?? version
  return first.length > 14 ? `${first.slice(0, 14)}…` : first
}

export function Sidebar({
  width,
  connections, loading, activeConnId, dbStates, refreshSignal,
  onLoadDatabases, onActivate, onNewConnection, onReloadConnections, onEditConnection,
  onDeleteConnection, onOpenTable, onOpenTableStructure, onTablesLoaded, onColumnsLoaded,
  onDesignTable,
  onDesignIndex, onCopyTable, onExportTable, onImportTable, onNewObject, onEditObject, onDropObject,
  onTruncateTable,
  onCreateDatabase, onDropDatabase, onExportDatabase, onImportDatabase, onManageUsers,
  onTreeSelection, canUse, drivers,
}: Props) {
  const toast = useToast()
  const can = (conn: Connection, capability: string) => canUse?.(conn, capability) ?? true
  const metaOf = (conn: Connection) => drivers.find((driver) => driver.id === conn.driver) ?? null
  const dbNoun = (conn: Connection) => databaseNoun(metaOf(conn))
  const dbNounOfConnId = (connId?: string | null) => {
    const conn = connections.find((item) => item.id === connId)
    return conn ? dbNoun(conn) : '数据库'
  }
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [tableStates, setTableStates] = useState<Record<string, LoadState<TableInfo>>>({})
  const [columnStates, setColumnStates] = useState<Record<string, LoadState<ColumnInfo>>>({})
  /** 结构版本号：刷新某张表时自增，让 TableSubTree 重新拉取 */
  const [structureVersion, setStructureVersion] = useState(0)
  const [routineStates, setRoutineStates] = useState<Record<string, LoadState<RoutineInfo>>>({})
  const [triggerStates, setTriggerStates] = useState<Record<string, LoadState<TriggerInfo>>>({})
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null)
  const [selectedTable, setSelectedTable] = useState<string | null>(null)
  const [, setAnnotationsVersion] = useState(0)

  // 搜索：作用范围是「当前选中的数据库」
  const [selectedDb, setSelectedDb] = useState<{ connId: string; database: string } | null>(null)
  const [searchText, setSearchText] = useState('')
  const [searchState, setSearchState] = useState<{ loading: boolean; error?: string; results?: SearchResultItem[] }>({
    loading: false,
  })

  useEffect(() => {
    void loadViewAnnotations().then(() => setAnnotationsVersion((version) => version + 1))
    const sync = () => setAnnotationsVersion((version) => version + 1)
    window.addEventListener(VIEW_ANNOTATIONS_EVENT, sync)
    return () => window.removeEventListener(VIEW_ANNOTATIONS_EVENT, sync)
  }, [])

  useEffect(() => {
    const keyword = searchText.trim()
    if (!keyword || !selectedDb) {
      setSearchState({ loading: false })
      return
    }
    let cancelled = false
    setSearchState({ loading: true })
    const timer = setTimeout(async () => {
      try {
        const result = await api.searchObjects(selectedDb.connId, selectedDb.database, keyword)
        if (!cancelled) setSearchState({ loading: false, results: result.results })
      } catch (err) {
        if (!cancelled) setSearchState({ loading: false, error: (err as ApiError).message })
      }
    }, 250)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
    // refreshSignal 变化 = 表结构发生了操作（建表/删表/复制表…）或手动刷新，
    // 搜索结果要跟着重查，否则左边还留着已经删掉的表、看不到新增的表
  }, [searchText, selectedDb, refreshSignal])

  /**
   * 当前连接变了（点了别的连接或别的标签页）：
   * 之前选中的库/表属于旧连接时清掉，否则搜索框和「新建查询」还会用旧库。
   */
  useEffect(() => {
    if (!activeConnId) return
    setSelectedDb((prev) => (prev && prev.connId !== activeConnId ? null : prev))
    setSelectedTable((prev) => (prev && !prev.startsWith(`${activeConnId}::`) ? null : prev))
  }, [activeConnId])

  // 库选中被清掉时搜索关键词也一起清，免得输入框里留着一串搜不了的词
  useEffect(() => {
    if (!selectedDb) setSearchText('')
  }, [selectedDb])

  const toggle = useCallback((key: string, fallback = false) => {
    setExpanded((prev) => ({ ...prev, [key]: !(prev[key] ?? fallback) }))
  }, [])

  const isOpen = useCallback(
    (key: string) => expanded[key] ?? false,
    [expanded],
  )

  /* ---------------- 数据加载 ---------------- */

  const loadTables = useCallback(
    async (conn: Connection, database: string, force = false) => {
      const key = `${conn.id}::${database}`
      if (!force && (tableStates[key]?.status === 'ready' || tableStates[key]?.status === 'loading')) return
      setTableStates((prev) => ({ ...prev, [key]: { status: 'loading' } }))
      try {
        const result = await api.listTables(conn.id, database)
        setTableStates((prev) => ({ ...prev, [key]: { status: 'ready', list: result.tables } }))
        onTablesLoaded(conn.id, database, result.tables)
      } catch (err) {
        setTableStates((prev) => ({ ...prev, [key]: { status: 'error', error: (err as ApiError).message } }))
      }
    },
    [onTablesLoaded, tableStates],
  )

  const loadRoutines = useCallback(
    async (conn: Connection, database: string, force = false) => {
      const key = `${conn.id}::${database}`
      if (!force && (routineStates[key]?.status === 'ready' || routineStates[key]?.status === 'loading')) return
      setRoutineStates((prev) => ({ ...prev, [key]: { status: 'loading' } }))
      try {
        const result = await api.listRoutines(conn.id, database)
        setRoutineStates((prev) => ({ ...prev, [key]: { status: 'ready', list: result.routines } }))
      } catch (err) {
        setRoutineStates((prev) => ({ ...prev, [key]: { status: 'error', error: (err as ApiError).message } }))
      }
    },
    [routineStates],
  )

  const loadTriggers = useCallback(
    async (conn: Connection, database: string, force = false) => {
      const key = `${conn.id}::${database}`
      if (!force && (triggerStates[key]?.status === 'ready' || triggerStates[key]?.status === 'loading')) return
      setTriggerStates((prev) => ({ ...prev, [key]: { status: 'loading' } }))
      try {
        const result = await api.listTriggers(conn.id, database)
        setTriggerStates((prev) => ({ ...prev, [key]: { status: 'ready', list: result.triggers } }))
      } catch (err) {
        setTriggerStates((prev) => ({ ...prev, [key]: { status: 'error', error: (err as ApiError).message } }))
      }
    },
    [triggerStates],
  )

  const loadColumns = useCallback(
    async (conn: Connection, database: string, schema: string, table: string, force = false) => {
      const key = `${conn.id}::${database}::${schema}::${table}`
      if (!force && (columnStates[key]?.status === 'loading' || columnStates[key]?.status === 'ready')) return
      setColumnStates((prev) => ({ ...prev, [key]: { status: 'loading' } }))
      try {
        // force 时带 refresh=1，让服务端把主键/类型缓存也一起作废（改完表结构后必须重读）
        const result = await api.listColumns(conn.id, database, schema, table, force)
        setColumnStates((prev) => ({ ...prev, [key]: { status: 'ready', list: result.columns } }))
        onColumnsLoaded(conn.id, database, schema, table, result.columns)
      } catch (err) {
        setColumnStates((prev) => ({ ...prev, [key]: { status: 'error', error: (err as ApiError).message } }))
      }
    },
    [columnStates, onColumnsLoaded],
  )

  useEffect(() => {
    if (!activeConnId) return
    setExpanded((prev) => (prev[`conn:${activeConnId}`] ? prev : { ...prev, [`conn:${activeConnId}`]: true }))
    onLoadDatabases(activeConnId)
  }, [activeConnId, onLoadDatabases])

  /**
   * 展开的每条连接都要把库列表读出来，而不是只读「当前连接」：
   * 之前只按 activeConnId 自动加载，点开别的连接的箭头会一直停在
   * 「正在读取数据库列表…」，必须手动点一次「刷新库列表」。
   */
  const openConnIds = connections
    .filter((conn) => expanded[`conn:${conn.id}`])
    .map((conn) => conn.id)
    .join(',')
  useEffect(() => {
    if (!openConnIds) return
    for (const id of openConnIds.split(',')) onLoadDatabases(id)
  }, [openConnIds, onLoadDatabases])

  useEffect(() => {
    if (refreshSignal === 0) return
    setTableStates({})
    setColumnStates({})
    setRoutineStates({})
    setTriggerStates({})
  }, [refreshSignal])

  /* ---------------- 刷新 ---------------- */

  /** 刷新一个库：表/视图/函数/触发器 + 字段缓存全部作废 */
  const refreshDatabase = useCallback(
    async (conn: Connection, database: string) => {
      const keysToDrop = [`${conn.id}::${database}`]
      setTableStates((prev) => {
        const next = { ...prev }
        for (const key of keysToDrop) delete next[key]
        return next
      })
      setRoutineStates((prev) => {
        const next = { ...prev }
        for (const key of keysToDrop) delete next[key]
        return next
      })
      setTriggerStates((prev) => {
        const next = { ...prev }
        for (const key of keysToDrop) delete next[key]
        return next
      })
      setColumnStates((prev) => {
        const next = { ...prev }
        for (const key of Object.keys(next)) {
          if (key.startsWith(`${conn.id}::${database}::`)) delete next[key]
        }
        return next
      })
      await Promise.all([loadTables(conn, database, true), loadRoutines(conn, database, true), loadTriggers(conn, database, true)])
    },
    [loadTables, loadRoutines, loadTriggers],
  )

  /** 刷新单表：只重读字段 */
  const refreshTable = useCallback(
    async (conn: Connection, database: string, schema: string, table: string) => {
      const key = `${conn.id}::${database}::${schema}::${table}`
      setColumnStates((prev) => {
        const next = { ...prev }
        delete next[key]
        return next
      })
      // 让树里的子树也重新读一次（列/索引/触发器都可能变了）
      setStructureVersion((value) => value + 1)
      await loadColumns(conn, database, schema, table, true)
    },
    [loadColumns],
  )

  /* ---------------- 右键菜单 ---------------- */

  const testConnection = async (conn: Connection) => {
    try {
      const result = await api.testConnection(conn.id)
      toast.ok(`连接正常 · ${result.serverVersion ?? ''}`)
    } catch (err) {
      toast.err((err as ApiError).message)
    }
  }

  const openConnMenu = (conn: Connection, x: number, y: number) => {
    const handlers: Record<ConnectionMenuAction, () => void> = {
      createDatabase: () => onCreateDatabase(conn),
      users: () => onManageUsers(conn),
      refreshDatabases: () => onLoadDatabases(conn.id, true),
      editConnection: () => onEditConnection(conn),
      testConnection: () => void testConnection(conn),
      deleteConnection: () => onDeleteConnection(conn),
    }
    const items: MenuItem[] = buildConnectionMenu({
      meta: metaOf(conn),
      can: (capability) => can(conn, capability),
    }).map((entry) =>
      entry.kind === 'separator'
        ? { separator: true, label: '' }
        : {
            label: entry.label,
            icon: entry.icon,
            disabled: entry.disabled,
            danger: entry.danger,
            onClick: handlers[entry.action],
          },
    )
    setMenu({ x, y, items })
  }

  /** 分类节点（表/视图/函数/触发器）的右键菜单：新建 + 刷新 */
  const openCategoryMenu = (conn: Connection, database: string, schema: string, kind: CategoryKind, event: React.MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    const label = CATEGORIES[kind].label
    setMenu({
      x: event.clientX,
      y: event.clientY,
      items: [
        {
          label: kind === 'tables' ? '新建表…' : `新建${label.replace('函数', '函数/存储过程')}…`,
          icon: 'plus',
          disabled: !can(conn, 'ddl'),
          onClick: () => {
            if (kind === 'tables') onDesignTable(conn, database)
            else onNewObject(conn, database, schema, kind)
          },
        },
        {
          label: `刷新${label}`,
          icon: 'refresh',
          onClick: () => {
            if (kind === 'tables' || kind === 'views') void loadTables(conn, database, true)
            else if (kind === 'routines') void loadRoutines(conn, database, true)
            else void loadTriggers(conn, database, true)
          },
        },
      ],
    })
  }

  const openRoutineMenu = (conn: Connection, database: string, routine: RoutineInfo, event: React.MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    setMenu({
      x: event.clientX,
      y: event.clientY,
      items: [
        {
          label: '编辑定义…',
          icon: 'edit',
          disabled: !can(conn, 'ddl'),
          onClick: () =>
            onEditObject(conn, database, {
              type: 'routine',
              name: routine.name,
              schema: routine.schema,
              routineType: routine.type,
            }),
        },
        {
          label: '复制名称',
          icon: 'copy',
          onClick: async () => {
            await navigator.clipboard.writeText(routine.name)
            toast.ok(`已复制 ${routine.name}`)
          },
        },
        { separator: true, label: '' },
        { label: '刷新函数', icon: 'refresh', onClick: () => void loadRoutines(conn, database, true) },
        {
          label: `删除${routine.type === 'procedure' ? '存储过程' : '函数'}…`,
          icon: 'trash',
          danger: true,
          disabled: !can(conn, 'ddl'),
          onClick: () =>
            onDropObject(conn, database, {
              type: 'routine',
              name: routine.name,
              schema: routine.schema,
              routineType: routine.type,
            }),
        },
      ],
    })
  }

  const openTriggerMenu = (conn: Connection, database: string, trigger: TriggerInfo, event: React.MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    setMenu({
      x: event.clientX,
      y: event.clientY,
      items: [
        {
          label: '编辑定义…',
          icon: 'edit',
          disabled: !can(conn, 'ddl'),
          onClick: () =>
            onEditObject(conn, database, {
              type: 'trigger',
              name: trigger.name,
              schema: trigger.schema,
              table: trigger.table,
            }),
        },
        {
          label: '复制名称',
          icon: 'copy',
          onClick: async () => {
            await navigator.clipboard.writeText(trigger.name)
            toast.ok(`已复制 ${trigger.name}`)
          },
        },
        { separator: true, label: '' },
        { label: '刷新触发器', icon: 'refresh', onClick: () => void loadTriggers(conn, database, true) },
        {
          label: '删除触发器…',
          icon: 'trash',
          danger: true,
          disabled: !can(conn, 'ddl'),
          onClick: () =>
            onDropObject(conn, database, {
              type: 'trigger',
              name: trigger.name,
              schema: trigger.schema,
              table: trigger.table,
            }),
        },
      ],
    })
  }

  const openTableMenu = (conn: Connection, database: string, table: TableInfo, event: React.MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    const state = tableStates[`${conn.id}::${database}`]
    // InnoDB 的 table_rows 对小表经常是 0，估算值为 0 时干脆不显示，免得误导
    const estimate = table.rows ?? state?.list?.find((item) => item.name === table.name)?.rows
    const rowsEstimate = estimate && estimate > 0 ? estimate : undefined
    setSelectedTable(`${conn.id}::${database}::${table.schema}::${table.name}`)
    onTreeSelection?.({ connId: conn.id, database, table: table.name })
    const isView = table.type === 'view'
    setMenu({
      x: event.clientX,
      y: event.clientY,
      items: [
        { label: isView ? '查看数据' : '打开数据', icon: 'table', onClick: () => onOpenTable(conn, database, table) },
        { label: '查看结构', icon: 'columns', onClick: () => onOpenTableStructure(conn, database, table) },
        { separator: true, label: '' },
        isView
          ? {
              label: '编辑视图定义…',
              icon: 'edit',
              disabled: !can(conn, 'ddl'),
              onClick: () =>
                onEditObject(conn, database, { type: 'view', name: table.name, schema: table.schema }),
            }
          : { label: '设计表', icon: 'edit', disabled: !can(conn, 'ddl'), onClick: () => onDesignTable(conn, database, table) },
        isView
          ? {
              label: '复制视图名',
              icon: 'copy',
              onClick: async () => {
                await navigator.clipboard.writeText(table.name)
                toast.ok(`已复制 ${table.name}`)
              },
            }
          : { label: '复制表…', icon: 'copy', disabled: !can(conn, 'ddl'), onClick: () => onCopyTable(conn, database, table) },
        { separator: true, label: '' },
        {
          label: '导出数据…',
          icon: 'download',
          disabled: !can(conn, 'export'),
          onClick: () => onExportTable(conn, database, table, rowsEstimate),
        },
        ...(isView
          ? []
          : [
              {
                label: '导入数据…',
                icon: 'upload' as const,
                disabled: !can(conn, 'edit'),
                onClick: async () => {
                  try {
                    const result = await api.listColumns(conn.id, database, table.schema, table.name)
                    onImportTable(conn, database, table, result.columns)
                  } catch (err) {
                    toast.err((err as ApiError).message)
                  }
                },
              },
            ]),
        { separator: true, label: '' },
        { label: isView ? '刷新视图' : '刷新表', icon: 'refresh', onClick: () => void refreshTable(conn, database, table.schema, table.name) },
        // 视图没有 TRUNCATE 语义，只在基础表上给这一项
        ...(isView
          ? []
          : [
              {
                label: '清空表…',
                icon: 'trash' as const,
                danger: true,
                disabled: !can(conn, 'ddl'),
                onClick: () =>
                  onTruncateTable(conn, database, { name: table.name, schema: table.schema, rows: table.rows }),
              },
            ]),
        {
          label: isView ? '删除视图…' : '删除表…',
          icon: 'trash',
          danger: true,
          disabled: !can(conn, 'ddl'),
          onClick: () =>
            onDropObject(conn, database, {
              type: isView ? 'view' : 'table',
              name: table.name,
              schema: table.schema,
            }),
        },
      ],
    })
  }

  const openDatabaseMenu = (conn: Connection, database: string, event: React.MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    setSelectedDb({ connId: conn.id, database })
    const handlers: Record<DatabaseMenuAction, () => void> = {
      refresh: () => void refreshDatabase(conn, database),
      createTable: () => onDesignTable(conn, database),
      createDatabase: () => onCreateDatabase(conn),
      exportDatabase: () => onExportDatabase(conn, database),
      importDatabase: () => onImportDatabase(conn, database),
      copyName: async () => {
        await navigator.clipboard.writeText(database)
        toast.ok(`已复制 ${database}`)
      },
      dropDatabase: () => onDropDatabase(conn, database),
    }
    const items: MenuItem[] = buildDatabaseMenu({
      meta: metaOf(conn),
      can: (capability) => can(conn, capability),
    }).map((entry) =>
      entry.kind === 'separator'
        ? { separator: true, label: '' }
        : {
            label: entry.label,
            icon: entry.icon,
            disabled: entry.disabled,
            danger: entry.danger,
            onClick: handlers[entry.action],
          },
    )
    setMenu({ x: event.clientX, y: event.clientY, items })
  }

  /* ---------------- 渲染：字段 / 表 / 函数 ---------------- */

  const renderColumns = (conn: Connection, database: string, schema: string, table: string, indent: number) => {
    const key = `${conn.id}::${database}::${schema}::${table}`
    const state = columnStates[key]
    if (!state) {
      void loadColumns(conn, database, schema, table)
      return <div className="tree-empty" style={{ paddingLeft: indent }}>正在读取字段…</div>
    }
    if (state.status === 'error') {
      return (
        <div className="tree-error" style={{ paddingLeft: indent }} onClick={() => {
          setColumnStates((prev) => {
            const next = { ...prev }
            delete next[key]
            return next
          })
        }}>
          字段读取失败：{state.error}
        </div>
      )
    }
    if (state.status === 'loading' || !state.list) {
      return <div className="tree-empty" style={{ paddingLeft: indent }}>正在读取字段…</div>
    }
    return state.list.map((column) => (
      <div
        className="tree-row"
        key={`${key}-${column.name}`}
        style={{ paddingLeft: indent }}
        data-node="column"
        data-name={column.name}
        title={`${column.dataType}${column.nullable ? ' 可空' : ' 非空'}${column.default != null ? ` · 默认 ${column.default}` : ''}${column.comment ? ` · ${column.comment}` : ''}`}
      >
        <Icon name="columns" size={13} className="tree-icon" />
        <span className="tree-label">{column.name}</span>
        {column.key === 'PRI' ? <span className="tree-badge pk">PK</span> : null}
        {column.key === 'UNI' ? <span className="tree-badge pk">UQ</span> : null}
        {column.key === 'MUL' ? <span className="tree-badge pk">IX</span> : null}
        {column.comment ? <span className="tree-comment">{column.comment}</span> : null}
        <span className="tree-meta">{column.dataType}</span>
      </div>
    ))
  }

  const renderTableRow = (conn: Connection, database: string, table: TableInfo, indent: number) => {
    const columnKey = `${conn.id}::${database}::${table.schema}::${table.name}`
    const isExpanded = isOpen(`col:${columnKey}`)
    const rowKey = `${conn.id}::${database}::${table.schema}::${table.name}`
    // InnoDB 的 TABLE_ROWS 是统计估算值（刚建表/刚插入时可能为 0），加 ≈ 前缀并隐藏 0
    const rowEstimate = table.rows && table.rows > 0 ? `≈${compactNumber(table.rows)}` : null

    const details = [
      table.comment ? `注释：${table.comment}` : null,
      table.engine ? `引擎：${table.engine}` : null,
      table.collation ? `排序规则：${table.collation}` : null,
      table.columns != null ? `列数：${table.columns}` : null,
      table.rows != null ? `约 ${table.rows} 行` : null,
      formatBytes(table.bytes) ? `大小：${formatBytes(table.bytes)}` : null,
    ].filter(Boolean)
    const privateAlias = table.type === 'view'
      ? readViewAnnotation(viewAnnotationKey(conn.id, database, table.schema, table.name)).alias?.trim()
      : ''

    return (
      <div key={rowKey}>
        <div
          className={`tree-row ${selectedTable === rowKey ? 'selected' : ''}`}
          style={{ paddingLeft: indent }}
          data-node="table"
          data-name={table.name}
          data-type={table.type}
          onClick={() => {
            setSelectedTable(rowKey)
            // 点表时把搜索范围也切到它所属的库
            setSelectedDb({ connId: conn.id, database })
            onTreeSelection?.({ connId: conn.id, database, table: table.name })
            onOpenTable(conn, database, table)
          }}
          onContextMenu={(event) => openTableMenu(conn, database, table, event)}
          title={`${table.schema}.${table.name}${details.length ? `\n${details.join('\n')}` : ''}\n（单击打开数据）`}
        >
          <span
            className={`caret ${isExpanded ? 'open' : ''}`}
            style={{ marginLeft: -2 }}
            onClick={(event) => {
              event.stopPropagation()
              toggle(`col:${columnKey}`)
            }}
          >
            <Icon name={isExpanded ? 'chevron-down' : 'chevron-right'} size={12} />
          </span>
          <Icon name={table.type === 'view' ? 'view' : 'table'} size={13} className="tree-icon" />
          <span className="tree-label">{table.name}</span>
          {privateAlias ? <span className="tree-private-alias" title={`仅自己可见：${privateAlias}`}>· {privateAlias}</span> : null}
          {table.comment ? <span className="tree-comment" title={table.comment}>- {table.comment}</span> : null}
          <span className="tree-meta">
            {table.columns != null ? `${table.columns}列` : ''}
            {table.columns != null && rowEstimate ? ' · ' : ''}
            {rowEstimate ? `${rowEstimate}行` : ''}
          </span>
        </div>
        {isExpanded ? (
          <TableSubTree
            conn={conn}
            database={database}
            schema={table.schema}
            table={table.name}
            indent={indent + 14}
            expanded={expanded}
            toggle={toggle}
            refreshKey={refreshSignal + structureVersion}
            onOpenIndex={
              can(conn, 'index')
                ? (tableName, indexName) =>
                    onDesignIndex?.(
                      conn,
                      database,
                      { schema: table.schema, name: tableName, type: 'table' },
                      indexName,
                    )
                : undefined
            }
          />
        ) : null}
      </div>
    )
  }

  const renderRoutineRow = (conn: Connection, database: string, routine: RoutineInfo, indent: number) => (
    <div
      className="tree-row"
      key={`${conn.id}::${database}::${routine.schema}::${routine.type}::${routine.name}`}
      style={{ paddingLeft: indent }}
      data-node="routine"
      data-name={routine.name}
      title={`${routine.type === 'procedure' ? '存储过程' : '函数'} ${routine.name}${routine.comment ? `\n${routine.comment}` : ''}`}
      onClick={() => toast.info(`${routine.type === 'procedure' ? '存储过程' : '函数'}：${routine.name}`)}
      onContextMenu={(event) => openRoutineMenu(conn, database, routine, event)}
    >
      <span className="caret empty" />
      <Icon name="fn" size={13} className="tree-icon cat-routines" />
      <span className="tree-label">{routine.name}</span>
      <span className="tree-badge">{routine.type === 'procedure' ? 'PROC' : 'FN'}</span>
    </div>
  )

  const renderTriggerRow = (conn: Connection, database: string, trigger: TriggerInfo, indent: number) => (
    <div
      className="tree-row"
      key={`${conn.id}::${database}::${trigger.schema}::${trigger.name}`}
      style={{ paddingLeft: indent }}
      data-node="trigger"
      data-name={trigger.name}
      title={[
        `触发器 ${trigger.name}`,
        `表：${trigger.table}`,
        trigger.timing && trigger.event ? `${trigger.timing} ${trigger.event}` : null,
        trigger.statement || null,
      ].filter(Boolean).join('\n')}
      onClick={() => toast.info(`触发器 ${trigger.name}（${trigger.table}${trigger.event ? ` · ${trigger.event}` : ''}）`)}
      onContextMenu={(event) => openTriggerMenu(conn, database, trigger, event)}
    >
      <span className="caret empty" />
      <Icon name="trigger" size={13} className="tree-icon cat-triggers" />
      <span className="tree-label">{trigger.name}</span>
      <span className="tree-meta">{trigger.table}</span>
    </div>
  )

  /* ---------------- 渲染：分类 ---------------- */

  const renderCategory = (params: {
    conn: Connection
    database: string
    schema: string
    kind: CategoryKind
    indent: number
    count?: number
    loadError?: string
    items: React.ReactNode[] | null
    onExpand?: () => void
  }) => {
    const { conn, database, schema, kind, indent, count, loadError, items, onExpand } = params
    const meta = CATEGORIES[kind]
    const key = `cat:${conn.id}:${database}:${schema}:${kind}`
    const open = isOpen(key)
    return (
      <div key={key}>
        <div
          className="tree-row tree-cat"
          data-node="category"
          data-name={kind}
          style={{ paddingLeft: indent }}
          onClick={() => {
            if (!open && onExpand) onExpand()
            toggle(key)
          }}
          onContextMenu={(event) => openCategoryMenu(conn, database, schema, kind, event)}
        >
          <span className={`caret ${open ? 'open' : ''}`} style={{ marginLeft: -2 }}>
            <Icon name={open ? 'chevron-down' : 'chevron-right'} size={12} />
          </span>
          <Icon name={meta.icon} size={13} className={`tree-icon cat-${kind}`} />
          <span className="tree-label">{meta.label}</span>
          {count != null ? <span className="tree-badge">{count}</span> : null}
        </div>
        {open
          ? loadError
            ? <div className="tree-error" style={{ paddingLeft: indent + 14 }}>{loadError}</div>
            : items === null
              ? <div className="tree-empty" style={{ paddingLeft: indent + 14 }}>正在读取…</div>
              : items.length === 0
                ? <div className="tree-empty" style={{ paddingLeft: indent + 14 }}>{meta.empty}</div>
                : items
          : null}
      </div>
    )
  }

  const renderCategories = (conn: Connection, database: string, schema: string, allTables: TableInfo[], indent: number) => {
    const scoped = schema ? allTables.filter((table) => table.schema === schema) : allTables
    const tables = scoped.filter((table) => table.type === 'table')
    const views = scoped.filter((table) => table.type === 'view')

    const routineKey = `${conn.id}::${database}`
    const routineState = routineStates[routineKey]
    const routines = routineState?.list?.filter((routine) => !schema || routine.schema === schema) ?? null

    const triggerState = triggerStates[routineKey]
    const triggers = triggerState?.list?.filter((trigger) => !schema || trigger.schema === schema) ?? null

    return (
      <>
        {renderCategory({
          conn, database, schema, kind: 'tables', indent, count: tables.length,
          items: tables.map((table) => renderTableRow(conn, database, table, indent + 14)),
        })}
        {renderCategory({
          conn, database, schema, kind: 'views', indent, count: views.length,
          items: views.map((table) => renderTableRow(conn, database, table, indent + 14)),
        })}
        {renderCategory({
          conn, database, schema, kind: 'routines', indent,
          count: routines?.length,
          loadError: routineState?.status === 'error' ? routineState.error : undefined,
          onExpand: () => { void loadRoutines(conn, database) },
          items: routines ? routines.map((routine) => renderRoutineRow(conn, database, routine, indent + 14)) : null,
        })}
        {renderCategory({
          conn, database, schema, kind: 'triggers', indent,
          count: triggers?.length,
          loadError: triggerState?.status === 'error' ? triggerState.error : undefined,
          onExpand: () => { void loadTriggers(conn, database) },
          items: triggers ? triggers.map((trigger) => renderTriggerRow(conn, database, trigger, indent + 14)) : null,
        })}
      </>
    )
  }

  /* ---------------- 渲染：库 / schema ---------------- */

  const renderDatabaseChildren = (conn: Connection, database: string) => {
    const key = `${conn.id}::${database}`
    const state = tableStates[key]
    if (!state) {
      void loadTables(conn, database)
      return <div className="tree-empty" style={{ paddingLeft: 22 }}>正在读取对象…</div>
    }
    if (state.status === 'error') {
      return (
        <div className="tree-error" style={{ paddingLeft: 22 }} onClick={() => loadTables(conn, database, true)}>
          读取失败：{state.error}（点击重试）
        </div>
      )
    }
    if (state.status === 'loading' || !state.list) {
      return <div className="tree-empty" style={{ paddingLeft: 22 }}>正在读取对象…</div>
    }

    const allTables = state.list
    if (conn.driver !== 'postgres') {
      return renderCategories(conn, database, '', allTables, 22)
    }

    const groups = new Map<string, TableInfo[]>()
    for (const table of allTables) {
      const list = groups.get(table.schema) ?? []
      list.push(table)
      groups.set(table.schema, list)
    }
    if (groups.size === 0) {
      return <div className="tree-empty" style={{ paddingLeft: 22 }}>这个库里没有对象</div>
    }
    const names = [...groups.keys()].sort((a, b) => (a === 'public' ? -1 : b === 'public' ? 1 : a.localeCompare(b)))
    return names.map((schema) => {
      const schemaKey = `schema:${conn.id}:${database}:${schema}`
      const open = expanded[schemaKey] ?? schema === 'public'
      const tables = groups.get(schema) ?? []
      return (
        <div key={schemaKey}>
          <div
            className="tree-row"
            style={{ paddingLeft: 22 }}
            data-node="schema"
            data-name={schema}
            onClick={() => toggle(schemaKey, schema === 'public')}
            title={`schema ${schema} · ${tables.length} 个对象`}
          >
            <span className={`caret ${open ? 'open' : ''}`} style={{ marginLeft: -2 }}>
              <Icon name={open ? 'chevron-down' : 'chevron-right'} size={12} />
            </span>
            <Icon name="schema" size={13} className="tree-icon" />
            <span className="tree-label">{schema}</span>
            <span className="tree-badge">{tables.length}</span>
          </div>
          {open ? renderCategories(conn, database, schema, allTables, 34) : null}
        </div>
      )
    })
  }

  const renderDatabases = (conn: Connection) => {
    const state = dbStates[conn.id]
    const noun = dbNoun(conn)
    if (!state || state.status === 'idle' || state.status === 'loading') {
      return <div className="tree-empty" style={{ paddingLeft: 22 }}>正在读取{noun}列表…</div>
    }
    if (state.status === 'error') {
      return (
        <div className="tree-error" style={{ paddingLeft: 22 }} onClick={() => onLoadDatabases(conn.id, true)}>
          读取失败：{state.error}（点击重试）
        </div>
      )
    }
    const list = state.list ?? []
    if (list.length === 0) return <div className="tree-empty" style={{ paddingLeft: 22 }}>没有可见的{noun}</div>
    return list.map((database) => {
      const dbKey = `db:${conn.id}:${database.name}`
      const open = expanded[dbKey] ?? false
      const isSelectedDb = selectedDb?.connId === conn.id && selectedDb?.database === database.name
      const hint = [
        database.charset ? `字符集：${database.charset}` : null,
        formatBytes(database.bytes) ? `大小：${formatBytes(database.bytes)}` : null,
        database.system ? `系统${noun}` : null,
      ].filter(Boolean)
      return (
        <div key={dbKey}>
          <div
            className={`tree-row ${database.system ? 'dim' : ''} ${isSelectedDb ? 'selected' : ''}`}
            style={{ paddingLeft: 10 }}
            data-node="db"
            data-name={database.name}
            onClick={() => {
              setSelectedDb({ connId: conn.id, database: database.name })
              onTreeSelection?.({ connId: conn.id, database: database.name })
              if (!open) void loadTables(conn, database.name)
              toggle(dbKey)
            }}
            onContextMenu={(event) => openDatabaseMenu(conn, database.name, event)}
            title={hint.length ? hint.join('\n') : undefined}
          >
            <span className={`caret ${open ? 'open' : ''}`} style={{ marginLeft: -2 }}>
              <Icon name={open ? 'chevron-down' : 'chevron-right'} size={12} />
            </span>
            <Icon name="database" size={13} className="tree-icon db-icon" />
            <span className="tree-label">{database.name}</span>
            {database.system ? <span className="tree-badge">SYS</span> : null}
          </div>
          {open ? renderDatabaseChildren(conn, database.name) : null}
        </div>
      )
    })
  }

  const empty = !loading && connections.length === 0

  return (
    <div className="sidebar" style={{ width }}>
      <div className="sidebar-head">
        <span className="sidebar-title">连接</span>
        <button className="mini-btn" onClick={onNewConnection} title="新建连接">
          <Icon name="plus" size={15} />
        </button>
        <button className="mini-btn" onClick={onReloadConnections} title="刷新连接列表">
          <Icon name="refresh" size={14} />
        </button>
      </div>

      <div className="sidebar-search">
        <Icon name="search" size={13} className="search-icon" />
        <input
          className="search-input"
          value={searchText}
          placeholder={
            selectedDb
              ? `在 ${selectedDb.database} 中搜表名/列名/注释`
              : `先在下面选中一个${dbNounOfConnId(activeConnId)}再搜索`
          }
          disabled={!selectedDb}
          onChange={(event) => setSearchText(event.target.value)}
        />
        {searchText ? (
          <button className="mini-btn search-clear" onClick={() => setSearchText('')} title="清空">
            <Icon name="close" size={12} />
          </button>
        ) : null}
      </div>

      <div className="sidebar-scroll">
        {searchText.trim() && selectedDb ? (
          <div className="search-results">
            {searchState.loading ? <div className="tree-empty">搜索中…</div> : null}
            {searchState.error ? <div className="tree-error">{searchState.error}</div> : null}
            {!searchState.loading && !searchState.error && (searchState.results?.length ?? 0) === 0 ? (
              <div className="tree-empty">没有匹配的表或列</div>
            ) : null}
            {(searchState.results ?? []).map((item, index) => {
              const conn = connections.find((c) => c.id === selectedDb.connId)
              // 表结果可以展开看下级结构，和树里的表一致
              const searchKey = `search:${selectedDb.connId}::${selectedDb.database}::${item.schema}::${item.table}`
              const searchOpen = Boolean(expanded[searchKey])
              return (
                <div key={`${item.kind}-${item.table}-${item.column}-${index}`}>
                  <div
                    className={`search-row kind-${item.kind}`}
                    data-node="search-result"
                    data-kind={item.kind}
                    data-table={item.table}
                    title={item.comment || undefined}
                    onContextMenu={(event) => {
                      if (!conn) return
                      event.preventDefault()
                      const table: TableInfo = {
                        schema: item.schema,
                        name: item.table,
                        type: 'table',
                      }
                      openTableMenu(conn, selectedDb.database, table, event)
                    }}
                    onClick={() => {
                      if (!conn) return
                      const table: TableInfo = {
                        schema: item.schema,
                        name: item.table,
                        type: 'table',
                      }
                      if (item.kind === 'column') onOpenTableStructure(conn, selectedDb.database, table)
                      else onOpenTable(conn, selectedDb.database, table)
                    }}
                  >
                    {item.kind === 'table' ? (
                      <span
                        className={`caret ${searchOpen ? 'open' : ''}`}
                        data-action="expand-search-table"
                        onClick={(event) => {
                          event.stopPropagation()
                          toggle(searchKey)
                        }}
                        title={searchOpen ? '收起结构' : '展开看列 / 索引 / 触发器'}
                      >
                        <Icon name={searchOpen ? 'chevron-down' : 'chevron-right'} size={11} />
                      </span>
                    ) : null}
                    <Icon name={item.kind === 'table' ? 'table' : 'columns'} size={13} className="tree-icon" />
                    <span className="search-main">
                      <span className="search-name">
                        {item.kind === 'column' ? (
                          <>
                            {/* 字段结果：表名弱化 + 分隔点，字段名加粗，一眼看出从属关系 */}
                            <span className="search-owner">{item.table}</span>
                            <span className="search-dot">·</span>
                            <span className="search-field">{item.column}</span>
                          </>
                        ) : (
                          <span className="search-table">{item.table}</span>
                        )}
                      </span>
                      {item.kind === 'column' && item.sub ? (
                        <span className="search-type">{item.sub}</span>
                      ) : null}
                      {item.comment ? <span className="search-comment">{item.comment}</span> : null}
                    </span>
                    <span className={`search-kind-tag kind-${item.kind}`}>
                      {item.kind === 'table' ? '表' : '字段'}
                    </span>
                  </div>
                  {item.kind === 'table' && searchOpen && conn ? (
                    <TableSubTree
                      conn={conn}
                      database={selectedDb.database}
                      schema={item.schema}
                      table={item.table}
                      indent={26}
                      expanded={expanded}
                      toggle={toggle}
                      refreshKey={refreshSignal + structureVersion}
                      onOpenIndex={
                        can(conn, 'index')
                          ? (tableName, indexName) =>
                              onDesignIndex?.(
                                conn,
                                selectedDb.database,
                                { schema: item.schema, name: tableName, type: 'table' },
                                indexName,
                              )
                          : undefined
                      }
                    />
                  ) : null}
                </div>
              )
            })}
          </div>
        ) : (
          <>
        {loading ? <div className="empty-side">正在加载连接…</div> : null}

        {empty ? (
          <div className="empty-side">
            <Icon name="database" size={30} />
            <div>还没有配置数据库连接</div>
            <div style={{ marginTop: 10 }}>
              <button className="btn sm primary" onClick={onNewConnection}>
                <Icon name="plus" size={13} />
                新建连接
              </button>
            </div>
          </div>
        ) : null}

        {connections.map((conn) => {
          const connKey = `conn:${conn.id}`
          const open = expanded[connKey] ?? false
          const state = dbStates[conn.id]
          const version = state?.serverVersion || null
          const driverLabel = DRIVER_LABELS[conn.driver] ?? conn.driver
          return (
            <div className="tree-section" key={conn.id}>
              <div
                className={`conn-row ${activeConnId === conn.id ? 'active' : ''}`}
                data-node="conn"
                data-name={conn.name}
                onContextMenu={(event) => {
                  // 右键连接行 = 和「…」按钮同一份菜单
                  event.preventDefault()
                  event.stopPropagation()
                  openConnMenu(conn, event.clientX, event.clientY)
                }}
                onClick={() => {
                  // 点连接 = 切到这条连接：别的连接的库/表选中与搜索都要让位
                  if (selectedDb && selectedDb.connId !== conn.id) {
                    setSelectedDb(null)
                    setSearchText('')
                  }
                  if (selectedTable && !selectedTable.startsWith(`${conn.id}::`)) setSelectedTable(null)
                  onActivate(conn)
                  setExpanded((prev) => ({ ...prev, [connKey]: true }))
                }}
                title={[
                  conn.file || `${conn.user}@${conn.host}:${conn.port}`,
                  `${driverLabel}${version ? ` ${version}` : ''}`,
                  state?.list ? `${state.list.length} 个${dbNoun(conn)}` : null,
                ].filter(Boolean).join('\n')}
              >
                <span
                  className="caret"
                  onClick={(event) => {
                    event.stopPropagation()
                    toggle(connKey)
                  }}
                >
                  <Icon name={open ? 'chevron-down' : 'chevron-right'} size={12} />
                </span>
                <span className={`conn-icon ${conn.driver}`}>
                  {DRIVER_CODES[conn.driver] ?? String(conn.driver).slice(0, 2).toUpperCase()}
                </span>
                <div className="conn-body">
                  <span className="conn-title-row">
                    <span className="conn-name">{conn.name}</span>
                    {version ? <span className="conn-version">{shortVersion(version)}</span> : null}
                  </span>
                  <span className="conn-sub">
                    {conn.file || `${conn.user}@${conn.host}:${conn.port}`}
                  </span>
                </div>
                <div className="conn-actions">
                  <button
                    className="mini-btn"
                    onClick={(event) => {
                      event.stopPropagation()
                      const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
                      openConnMenu(conn, rect.right + 4, rect.bottom + 2)
                    }}
                    title="更多操作"
                  >
                    <Icon name="more" size={14} />
                  </button>
                </div>
              </div>
              {open ? <div className="tree">{renderDatabases(conn)}</div> : null}
            </div>
          )
        })}
          </>
        )}
      </div>

      <div className="sidebar-foot">
        <button className="btn sm" onClick={onNewConnection}>
          <Icon name="plus" size={13} />
          新建连接
        </button>
      </div>

      {menu ? <Menu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} /> : null}
    </div>
  )
}
