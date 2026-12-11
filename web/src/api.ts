import type {
  ColumnInfo, Connection, ConnectionInput, DatabaseInfo, DbUser, DdlResult, DriverMeta, ExportFormat, ImportResult,
  QueryResponse, RowMutationResult, RoutineInfo, SearchResultItem, TableDetail, TableInfo, TableSpec, TestResult,
  TriggerInfo, UserGrants, UserPayload, HistoryRecord, AuditRecord, AnalysisResult, SlowQueryResult, TableChildren, IndexInfo, IndexChange,
  LocksResult, BinlogInfoResult, BinlogEventsResult, RollbackPreviewResult, RollbackStatement,
} from './types'

export class ApiError extends Error {
  status: number
  code?: string
  detail?: string

  constructor(message: string, status = 0, code?: string, detail?: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.detail = detail
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response
  try {
    res = await fetch(`/api${path}`, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
    })
  } catch (err) {
    throw new ApiError(`无法连接后端服务，请确认 node server/index.js 仍在运行（${(err as Error).message}）`)
  }

  const text = await res.text()
  let data: any = null
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      data = null
    }
  }

  if (!res.ok) {
    const error = data?.error || {}
    throw new ApiError(error.message || `请求失败（HTTP ${res.status}）`, res.status, error.code, error.detail)
  }
  return data as T
}

const qs = (params: Record<string, string | number | undefined>) => {
  const usp = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value != null && value !== '') usp.set(key, String(value))
  }
  const s = usp.toString()
  return s ? `?${s}` : ''
}

export const api = {
  meta: () => request<{ drivers: DriverMeta[] }>('/meta'),

  /** 重新检测外部驱动（达梦 dmdb 手动安装后调用，省掉重启服务） */
  reloadDriver: (id: string) =>
    request<{ ok: boolean; driver: string; installed: boolean }>(`/drivers/${id}/reload`, {
      method: 'POST',
    }),

  /** 从 npm 官方源安装外部驱动（用户点「安装驱动」触发） */
  installDriver: (id: string) =>
    request<{
      ok: boolean
      driver: string
      installed: boolean
      already?: boolean
      version?: string
      files?: number
      source?: string
    }>(`/drivers/${id}/install`, { method: 'POST', body: JSON.stringify({}) }),

  /** 导入用户选择的驱动压缩包（zip / tgz，只复制不做下载） */
  importDriverArchive: (id: string, fileName: string, data: string) =>
    request<{ ok: boolean; driver: string; installed: boolean; files: number; version: string }>(
      `/drivers/${id}/import-archive`,
      { method: 'POST', body: JSON.stringify({ fileName, data }) },
    ),

  listConnections: () => request<{ connections: Connection[] }>('/connections'),

  createConnection: (input: ConnectionInput) =>
    request<{ connection: Connection }>('/connections', { method: 'POST', body: JSON.stringify(input) }),

  updateConnection: (id: string, input: ConnectionInput) =>
    request<{ connection: Connection }>(`/connections/${id}`, { method: 'PUT', body: JSON.stringify(input) }),

  deleteConnection: (id: string) => request<{ ok: boolean }>(`/connections/${id}`, { method: 'DELETE' }),

  testConnection: (id: string) => request<TestResult>(`/connections/${id}/test`, { method: 'POST' }),

  testDraft: (input: ConnectionInput & { linkId?: string }) =>
    request<TestResult>('/connections/test', { method: 'POST', body: JSON.stringify(input) }),

  listDatabases: (id: string) =>
    request<{ databases: DatabaseInfo[]; serverVersion?: string | null }>(`/connections/${id}/databases`),

  createDatabase: (payload: { connectionId: string; name: string; charset?: string; collation?: string }) =>
    request<{ ok: boolean; database: string; sql: string }>(`/connections/${payload.connectionId}/databases`, {
      method: 'POST',
      body: JSON.stringify({
        name: payload.name,
        charset: payload.charset || undefined,
        collation: payload.collation || undefined,
      }),
    }),

  dropDatabase: (payload: { connectionId: string; database: string; confirmName: string }) =>
    request<{ ok: boolean; database: string; sql: string }>(
      `/connections/${payload.connectionId}/databases/${encodeURIComponent(payload.database)}`,
      { method: 'DELETE', body: JSON.stringify({ confirmName: payload.confirmName }) },
    ),

  listTables: (id: string, database: string, refresh = false) =>
    request<{ database: string; tables: TableInfo[] }>(
      `/connections/${id}/tables${qs({ database, refresh: refresh ? 1 : undefined })}`,
    ),

  listColumns: (id: string, database: string, schema: string, table: string, refresh = false) =>
    request<{ columns: ColumnInfo[] }>(
      `/connections/${id}/columns${qs({ database, schema, table, refresh: refresh ? 1 : undefined })}`,
    ),

  listRoutines: (id: string, database: string) =>
    request<{ routines: RoutineInfo[] }>(`/connections/${id}/routines${qs({ database })}`),

  /** 表结构详情：属性 + 列 + 索引 + DDL */
  tableDetail: (id: string, database: string, schema: string, table: string) =>
    request<{ detail: TableDetail }>(`/connections/${id}/table-detail${qs({ database, schema, table })}`),

  /** 读一张表的索引（索引设计器） */
  tableIndexes: (id: string, database: string, schema: string, table: string) =>
    request<{ indexes: IndexInfo[] }>(`/tables/indexes${qs({ connectionId: id, database, schema, table })}`),

  /** 应用索引变更；dryRun=true 只回 SQL */
  applyIndexes: (
    id: string,
    database: string,
    table: string,
    changes: IndexChange[],
    options: { dryRun?: boolean; schema?: string } = {},
  ) =>
    request<{ ok: boolean; statements: string[]; executed: boolean }>('/tables/indexes', {
      method: 'POST',
      body: JSON.stringify({
        connectionId: id,
        database,
        table,
        schema: options.schema,
        changes,
        dryRun: options.dryRun,
      }),
    }),
  /** 树里展开表：拿列 / 索引 / 约束 / 外键 / 引用 / 触发器 */
  tableChildren: (id: string, database: string, schema: string, table: string) =>
    request<TableChildren>(`/connections/${id}/table-children${qs({ database, schema, table })}`),
  /** 在当前库里搜表名 / 列名 / 注释 */
  searchObjects: (id: string, database: string, keyword: string) =>
    request<{ results: SearchResultItem[] }>(`/connections/${id}/search${qs({ database, q: keyword })}`),

  /** 建表 / 改表：dryRun=true 只拿 SQL 预览 */
  tableDdl: (
    connectionId: string,
    database: string,
    spec: TableSpec,
    options: { dryRun?: boolean; schema?: string } = {},
  ) =>
    request<DdlResult>('/tables/ddl', {
      method: 'POST',
      body: JSON.stringify({ connectionId, database, spec, schema: options.schema, dryRun: options.dryRun }),
    }),

  /** 复制表：结构 +（可选）数据 */
  copyTable: (
    connectionId: string,
    database: string,
    payload: { schema?: string; table: string; newTable: string; withData: boolean },
  ) =>
    request<{ ok: boolean; statements: string[] }>('/tables/copy', {
      method: 'POST',
      body: JSON.stringify({ connectionId, database, ...payload }),
    }),

  /** 导入数据（内容由前端读文件后以文本提交） */
  importData: (
    connectionId: string,
    payload: {
      database: string
      schema?: string
      table: string
      format: string
      content: string
      columns?: string[]
      options?: { delimiter?: string; hasHeader?: boolean }
    },
  ) =>
    request<ImportResult>('/import', {
      method: 'POST',
      body: JSON.stringify({ connectionId, ...payload }),
    }),

  /* ---------------- SQL 历史 / 审计 ---------------- */

  queryHistory: (filters: { from?: number; to?: number; kinds?: string[]; keyword?: string; limit?: number }) =>
    request<{ total: number; items: HistoryRecord[] }>(
      `/history${qs({ ...filters, kinds: filters.kinds?.length ? filters.kinds.join(',') : undefined })}`,
    ),

  deleteHistory: (ids: string[]) =>
    request<{ ok: boolean; deleted: number }>('/history/delete', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    }),

  clearHistory: () => request<{ ok: boolean; deleted: number }>('/history/clear', { method: 'POST' }),

  queryAudit: (filters: { from?: number; to?: number; ops?: string[]; keyword?: string; limit?: number }) =>
    request<{ total: number; items: AuditRecord[]; stats: { total: number; latest: number | null } }>(
      `/audit${qs({ ...filters, ops: filters.ops?.length ? filters.ops.join(',') : undefined })}`,
    ),

  clearAudit: () => request<{ ok: boolean; deleted: number }>('/audit/clear', { method: 'POST' }),
  dataDir: () =>
    request<{ dir: string; files: { audit: string; history: string; connections: string } }>('/data-dir'),

  /* ---------------- 诊断 ---------------- */

  analyze: (payload: { connectionId: string; database?: string; sql: string }) =>
    request<AnalysisResult>('/analyze', { method: 'POST', body: JSON.stringify(payload) }),

  slowQueries: (payload: { connectionId: string; database?: string; minSeconds?: number; limit?: number }) =>
    request<SlowQueryResult>('/slow-queries', { method: 'POST', body: JSON.stringify(payload) }),

  locks: (payload: { connectionId: string; database?: string }) =>
    request<LocksResult>('/locks', { method: 'POST', body: JSON.stringify(payload) }),

  killSession: (payload: { connectionId: string; database?: string; sessionId: number }) =>
    request<{ ok: boolean; sql: string; sessionId: number }>('/locks/kill', {
      method: 'POST',
      body: JSON.stringify({ ...payload, confirm: true }),
    }),

  binlogInfo: (payload: { connectionId: string; database?: string }) =>
    request<BinlogInfoResult>('/binlog', { method: 'POST', body: JSON.stringify(payload) }),

  binlogEvents: (payload: { connectionId: string; database?: string; file: string; limit?: number }) =>
    request<BinlogEventsResult>('/binlog/events', { method: 'POST', body: JSON.stringify(payload) }),

  diagnosticsSwitch: (payload: {
    connectionId: string
    database?: string
    name: string
    enabled?: boolean
    value?: string | number
  }) =>
    request<{ ok: boolean; sql?: string; note?: string; runtime?: boolean; reason?: string; hint?: string }>(
      '/diagnostics/switch',
      { method: 'POST', body: JSON.stringify(payload) },
    ),
  binlogRollbackPreview: (payload: {
    connectionId: string
    database?: string
    file: string
    startTime?: string
    stopTime?: string
    tables?: string[]
  }) => request<RollbackPreviewResult>('/binlog/rollback/preview', { method: 'POST', body: JSON.stringify(payload) }),

  binlogRollbackExecute: (payload: {
    connectionId: string
    database?: string
    statements: Array<{ sql: string; op?: string; table?: string }>
  }) =>
    request<{ ok: boolean; executed: number; failed: number; committed: boolean; statements: number; elapsedMs: number }>(
      '/binlog/rollback/execute',
      { method: 'POST', body: JSON.stringify({ ...payload, confirm: true }) },
    ),
  /* ---------------- 用户管理 ---------------- */

  listUsers: (connectionId: string) =>
    request<{ driver: string; users: DbUser[] }>(`/connections/${connectionId}/users`),

  getUserGrants: (connectionId: string, name: string, host: string) =>
    request<UserGrants>(`/connections/${connectionId}/users/${encodeURIComponent(name)}/grants${qs({ host })}`),

  /** 只生成 SQL 不执行 */
  previewUserSql: (connectionId: string, payload: UserPayload) =>
    request<{ statements: string[] }>(`/connections/${connectionId}/users/preview`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  createUser: (connectionId: string, payload: UserPayload) =>
    request<{ ok: boolean; statements: string[] }>(`/connections/${connectionId}/users`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateUser: (connectionId: string, name: string, payload: UserPayload) =>
    request<{ ok: boolean; statements: string[] }>(
      `/connections/${connectionId}/users/${encodeURIComponent(name)}`,
      { method: 'PUT', body: JSON.stringify(payload) },
    ),

  dropUser: (connectionId: string, name: string, payload: { host?: string; confirmName: string }) =>
    request<{ ok: boolean; sql: string }>(`/connections/${connectionId}/users/${encodeURIComponent(name)}`, {
      method: 'DELETE',
      body: JSON.stringify(payload),
    }),

  /** 整库导出：直接下载 .sql 脚本 */
  exportDatabaseUrl: (connectionId: string, database: string) =>
    `/api/export/database${qs({ connectionId, database })}`,

  /** 整库导入：把 .sql 脚本逐条执行 */
  importDatabase: (
    connectionId: string,
    payload: { database?: string; content: string; stopOnError?: boolean },
  ) =>
    request<{
      ok: boolean
      total: number
      succeeded: number
      failed: number
      stoppedEarly: boolean
      failures: { index: number; status: string; sql?: string; error?: { message: string; code?: string } }[]
    }>('/import/database', {
      method: 'POST',
      body: JSON.stringify({ connectionId, ...payload }),
    }),

  /** 导出走浏览器下载，这里只拼 URL */
  exportUrl: (
    connectionId: string,
    payload: { database: string; schema?: string; table: string; format: string; where?: string; limit?: number },
  ) =>
    `/api/export${qs({
      connectionId,
      database: payload.database,
      schema: payload.schema,
      table: payload.table,
      format: payload.format,
      where: payload.where,
      limit: payload.limit,
    })}`,

  exportFormats: () => request<{ formats: ExportFormat[]; xlsxRowLimit: number }>('/export/formats'),

  /** 清空表（TRUNCATE，不可回滚） */
  truncateTable: (payload: {
    connectionId: string
    database: string
    schema?: string
    table: string
    restartIdentity?: boolean
    cascade?: boolean
  }) =>
    request<{ ok: boolean; sql: string }>('/tables/truncate', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  /** 视图/函数/触发器的定义 */
  objectDefinition: (params: {
    connectionId: string
    database: string
    schema?: string
    type: string
    name: string
    table?: string
  }) => request<{ sql: string | null; routineType?: string }>(`/objects/definition${qs({ ...params })}`),

  /** 删除对象（表/视图/函数/存储过程/触发器） */
  dropObject: (payload: {
    connectionId: string
    database: string
    schema?: string
    type: string
    name: string
    table?: string
    routineType?: string
  }) =>
    request<{ ok: boolean; sql: string }>('/objects/drop', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listTriggers: (id: string, database: string) =>
    request<{ triggers: TriggerInfo[] }>(`/connections/${id}/triggers${qs({ database })}`),

  /**
   * 按主键更新若干列。key / changes / expected 都是数组形态：
   * expected 里的旧值会参与 WHERE，用来做乐观锁。
   */
  updateRows: (payload: {
    connectionId: string
    database?: string
    schema?: string
    table: string
    key: Array<{ column: string; value: unknown }>
    changes: Array<{ column: string; value: unknown }>
    expected?: Array<{ column: string; value: unknown }>
  }) => request<RowMutationResult>('/rows/update', {
    method: 'POST',
    body: JSON.stringify(payload),
  }),

  deleteRows: (payload: {
    connectionId: string
    database?: string
    schema?: string
    table: string
    keys: Array<Array<{ column: string; value: unknown }>>
  }) => request<RowMutationResult>('/rows/delete', { method: 'POST', body: JSON.stringify(payload) }),

  insertRow: (payload: {
    connectionId: string
    database?: string
    schema?: string
    table: string
    values: Array<{ column: string; value: unknown }>
  }) => request<RowMutationResult>('/rows/insert', { method: 'POST', body: JSON.stringify(payload) }),

  runQuery: (payload: {
    connectionId: string
    database?: string
    sql: string
    maxRows?: number
    stopOnError?: boolean
    /** 整体事务：要么全成功，要么全部回滚 */
    transaction?: boolean
    timeoutMs?: number
    /** 后台预览（双击表看数据）不写入 SQL 历史 */
    skipHistory?: boolean
    /** 表标签页的明确目标（驱动据此判断结果集能否回表编辑） */
    target?: { schema?: string; table: string }
  }) => request<QueryResponse>('/query', { method: 'POST', body: JSON.stringify(payload) }),
}

/** 按驱动类型给标识符加引号（表名里带空格/大写/中文时必需） */
export function quoteIdent(name: string, driver: string) {
  if (driver === 'mssql') return `[${name.replace(/]/g, ']]')}]`
  if (['postgres', 'oracle', 'sqlite', 'dameng'].includes(driver)) {
    return `"${name.replace(/"/g, '""')}"`
  }
  return `\`${name.replace(/`/g, '``')}\``
}

/** 表的限定名：MySQL 带库，PostgreSQL / Oracle / 达梦带 schema，SQL Server 带 schema，SQLite 带库名 */
export function qualifyTable(driver: string, database: string, schema: string, table: string) {
  switch (driver) {
    case 'postgres':
      return `${quoteIdent(schema || 'public', driver)}.${quoteIdent(table, driver)}`
    case 'mssql':
      return `${quoteIdent(schema || 'dbo', driver)}.${quoteIdent(table, driver)}`
    case 'oracle':
    case 'dameng':
      return `${quoteIdent(schema || database, driver)}.${quoteIdent(table, driver)}`
    case 'sqlite':
      return `${quoteIdent(database || 'main', driver)}.${quoteIdent(table, driver)}`
    default:
      return `${quoteIdent(database, driver)}.${quoteIdent(table, driver)}`
  }
}

export function buildPreviewSql(
  driver: string,
  database: string,
  schema: string,
  table: string,
  limit = 200,
  filter = '',
) {
  const condition = String(filter || '').trim()
  const from = qualifyTable(driver, database, schema, table)
  const where = condition ? `\nWHERE ${condition}` : ''
  if (driver === 'mssql') {
    return `SELECT TOP ${limit} *\nFROM ${from}${where};`
  }
  if (driver === 'oracle' || driver === 'dameng') {
    // Oracle 11g 没有 FETCH FIRST，用 ROWNUM 子查询兼容；DM8 同样适用
    return `SELECT * FROM (\nSELECT *\nFROM ${from}${where}\n) WHERE ROWNUM <= ${limit};`
  }
  return `SELECT *\nFROM ${from}${where}\nLIMIT ${limit};`
}