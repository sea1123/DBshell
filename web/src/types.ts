export type DriverId = 'mysql' | 'postgres' | 'mariadb' | 'tidb' | 'mssql' | 'oracle' | 'sqlite' | 'dameng'

export interface SshConfig {
  enabled: boolean
  host: string
  port: number
  user: string
  keyPath: string
}

export interface SshConfigPublic extends SshConfig {
  hasPassword: boolean
  hasPassphrase: boolean
}

export interface Connection {
  id: string
  name: string
  driver: DriverId
  host: string
  port: number
  user: string
  database: string
  /** 文件型数据库（SQLite 等）的数据库文件路径 */
  file?: string
  ssl: boolean
  ssh?: SshConfigPublic
  hasPassword: boolean
  createdAt?: string | null
  updatedAt?: string | null
}

export interface SshInput {
  enabled: boolean
  host: string
  port: number
  user: string
  password?: string
  keyPath: string
  passphrase?: string
}

export interface ConnectionInput {
  name: string
  driver: DriverId
  host: string
  port: number
  user: string
  password?: string
  database: string
  /** 文件型数据库（SQLite 等）的数据库文件路径 */
  file?: string
  ssl: boolean
  ssh?: SshInput
}

export interface DatabaseInfo {
  name: string
  charset?: string
  bytes?: number
  system: boolean
}

/** MySQL 系：字符集 + 默认排序规则 */
export interface CharsetInfo {
  name: string
  defaultCollation?: string
}

/** MySQL 系：某个字符集下可选的排序规则 */
export interface CollationInfo {
  name: string
  charset: string
  default: boolean
}

export interface TableInfo {
  schema: string
  name: string
  type: 'table' | 'view'
  rows?: number
  bytes?: number
  comment?: string
  /** MySQL: InnoDB 等 */
  engine?: string
  collation?: string
  /** 列数 */
  columns?: number
}

export interface RoutineInfo {
  schema?: string
  name: string
  type: 'procedure' | 'function'
  comment?: string
}

export interface TriggerInfo {
  schema?: string
  name: string
  table: string
  timing?: string
  event?: string
  statement?: string
}

/** 搜索命中项：表 / 列 */
export interface SearchResultItem {
  kind: 'table' | 'column'
  schema: string
  table: string
  column?: string
  comment?: string
  /** 表类型或列类型 */
  sub?: string
}

/** 待插入的新行：只填了一部分也可以，保存时才真正 INSERT */
export interface PendingInsertRow {
  /** 本地唯一 id，用来定位是哪一行 */
  key: string
  statementIndex: number
  /** 列名 → 值；没有这个键表示「没填，用数据库默认值」，显式 null 才是 NULL */
  values: Record<string, unknown>
}

/** 一个标签页里所有未保存的行级改动 */
export interface PendingRowChanges {
  inserts: PendingInsertRow[]
  /** 待删除的行号（原结果里的下标） */
  deletes: number[]
}

/** 待保存的单元格修改：点「保存」才真正落库 */
export interface PendingEdit {
  statementIndex: number
  rowIndex: number
  colIndex: number
  value: unknown
  /** 编辑前的值，用作乐观锁的 expected */
  original: unknown
}
/** 设计表：一列的编辑态 */
export interface DesignColumn {
  /** 原名（改表时用于识别「这是同一列」，改名后 name 变、originalName 不变） */
  originalName?: string
  name: string
  type: string
  nullable: boolean
  default: string
  comment: string
  autoIncrement: boolean
  primaryKey: boolean
}

export interface TableSpec {
  mode: 'create' | 'alter'
  table: string
  comment: string
  engine?: string
  collation?: string
  columns: DesignColumn[]
}

export interface DdlResult {
  ok: boolean
  statements: string[]
  executed: boolean
  message?: string
}

export interface ExportFormat {
  value: string
  ext: string
  mime: string
  label: string
}

/** 导出/导入的进度与结果 */
export interface ImportResult {
  ok: boolean
  mode?: string
  inserted?: number
  statements?: number
  columns?: string[]
  total?: number
  message?: string
}

/** SQL 导入/导出内容：只表结构 / 只数据 / 两者都要 */
export type ContentMode = 'all' | 'schema' | 'data'

/** 整库 SQL 导入的最终结果（老 JSON 接口和进度流接口共用；cli = 本机 mysql 命令行导入） */
export interface DatabaseImportResult {
  ok: boolean
  mode?: 'cli'
  total?: number
  succeeded?: number
  failed?: number
  stoppedEarly?: boolean
  failures?: {
    index: number
    status: string
    sql?: string
    error?: { message: string; code?: string }
  }[]
  exitCode?: number
  durationMs?: number
  bytes?: number
  database?: string | null
  message?: string
  contentMode?: ContentMode
  rolledBack?: boolean
  committed?: boolean
  transaction?: { wrapped: boolean; rolledBack: boolean; committed: boolean }
  warnings?: string[]
}

/** 导入进度事件（NDJSON 流里逐行返回） */
export interface ImportProgressEvent {
  type: string
  phase?: string
  message?: string
  index?: number
  total?: number
  succeeded?: number
  failed?: number
  inserted?: number
  percent?: number
  bytes?: number
  totalBytes?: number
  elapsedMs?: number
}

/** 导出任务状态：先在服务端生成完整文件，完成后前端再下载 */
export interface ExportJobState {
  id: string
  kind: 'database' | 'table'
  status: 'running' | 'done' | 'error'
  fileName: string
  bytes: number
  rows: number
  phase: string
  objectDone: number
  objectTotal: number
  objectName: string
  estimatedRows: number | null
  percent: number | null
  startedAt: number
  finishedAt: number | null
  elapsedMs: number
  error?: { message: string; code?: string; detail?: string } | null
}
/** 表结构详情（「结构」页用） */
export interface TableDetail {
  schema: string
  name: string
  type: 'table' | 'view'
  info: {
    engine?: string
    collation?: string
    comment?: string
    autoIncrement?: string
    rows?: number
    dataLength?: number
    indexLength?: number
    totalLength?: number
    charset?: string
    createdAt?: string
    updatedAt?: string
    sizePretty?: string
  }
  columns: ColumnInfo[]
  indexes: Array<{ name: string; unique: boolean; primary?: boolean; type?: string; columns: string[] }>
  ddl?: string | null
}

/** 索引设计器用的索引结构 */
export interface IndexInfo {
  name: string
  unique: boolean
  primary?: boolean
  type: string
  comment: string
  columns: Array<{ name: string; desc?: boolean; prefix?: number | null }>
}

/** 索引变更（一条 = 一个操作） */
export interface IndexChange {
  op: 'add' | 'drop' | 'modify'
  name: string
  /** modify 时要删掉的原索引名（改名场景和 name 不同） */
  originalName?: string
  columns?: Array<{ name: string; desc?: boolean; prefix?: number | null }>
  unique?: boolean
  type?: string
  comment?: string
}
/** 树里展开一张表时拿到的下级节点 */
export interface TableChildren {
  columns: Array<{ name: string; type: string; nullable: boolean; key: string; comment?: string; default?: string | null }>
  indexes: Array<{ name: string; unique: boolean; columns: string[] }>
  foreignKeys: Array<{ name: string; columns: string[]; referencedTable: string; referencedColumns: string[] }>
  constraints: Array<{ name: string; type: string; columns: string[] }>
  triggers: Array<{ name: string; timing: string; event: string }>
  /** 被哪些表的哪个外键引用 */
  referencedBy?: Array<{ name: string; table: string; columns: string[] }>
}
/** 行级写操作的结果 */
export interface RowMutationResult {
  ok: boolean
  affectedRows: number
  changedRows?: number
  deletedRows?: number
  insertId?: string
  /** 0 行受影响时的原因：值没变 / 被别人改过 / 行已被删 */
  reason?: 'unchanged' | 'changed' | 'missing'
}

/** 结果集对应的可编辑上下文：所有列来自同一张基表，且知道主键 */
export interface EditColumnMeta {
  name: string
  dataType: string
  nullable: boolean
  default: string | null
  extra: string
}

export interface EditContext {
  schema: string
  table: string
  primaryKey: string[]
  /** 与结果列一一对应的基表列名 */
  columns: string[]
  /** 基表列的详细元信息（可空、类型、默认值） */
  columnMeta?: EditColumnMeta[]
}

export interface ColumnInfo {
  name: string
  dataType: string
  nullable: boolean
  default: string | null
  key?: string
  extra?: string
  comment?: string
  maxLength?: number
}

export interface ColumnMeta {
  name: string
  type: string
  /** 列的注释（MySQL 列注释 / PostgreSQL COMMENT ON COLUMN），没有就不带这个字段 */
  comment?: string
}

export interface StatementError {
  message: string
  detail?: string
  code?: string
  sqlState?: string
  errno?: number
  position?: number
  hint?: string
}

export interface StatementResult {
  index: number
  sql: string
  status: 'ok' | 'error'
  kind: 'rows' | 'command' | 'error'
  command?: string
  columns?: ColumnMeta[]
  rows?: unknown[][]
  rowCount?: number
  totalRows?: number
  truncated?: boolean
  /** 这批行是流式读取的（没有统计真实总行数） */
  streamed?: boolean
  affectedRows?: number
  changedRows?: number
  insertId?: string
  info?: string
  warnings?: number
  elapsedMs: number
  error?: StatementError
  /** 有值代表这一页结果可以直接在表格里改 */
  edit?: EditContext | null
}

export interface QueryResponse {
  statements: StatementResult[]
  statementCount: number
  elapsedMs: number
  database: string
  driver: DriverId
  warnings: string[]
  /** 整体事务模式的结果 */
  transaction?: { wrapped: boolean; rolledBack: boolean; committed: boolean }
  limits: { maxRows: number; timeoutMs: number; maxTotalRows: number }
}

export interface TestResult {
  ok: boolean
  elapsedMs?: number
  serverVersion?: string
  currentUser?: string
  extra?: Record<string, unknown>
  error?: StatementError
}

export interface DriverFormField {
  key: string
  label: string
  kind?: 'text' | 'number' | 'password' | 'file'
  placeholder?: string
  required?: boolean
  /** 栅格占几列（表单是两列布局） */
  span?: number
}

export interface DriverForm {
  kind: 'network' | 'file'
  fields: DriverFormField[]
}

export interface DriverInstall {
  /** builtin=随安装包；module=用户自装（如达梦 dmdb） */
  type: 'builtin' | 'module'
  package?: string
  dir?: string
  hint?: string
  /** 驱动目录的绝对路径（设置页「打开驱动目录」用） */
  path?: string
}

export interface DriverMeta {
  id: DriverId
  label: string
  defaultPort: number
  /** 新建连接时带出的默认用户名 */
  defaultUser?: string
  quote: string
  /** 连接表单字段；缺失时前端退回旧的两列固定表单 */
  form?: DriverForm
  /** 能力标记（query/browse/edit/ddl/users/routines/diagnose/binlog/createDatabase/dropDatabase） */
  capabilities?: string[]
  /** 侧栏里数据库节点的称呼：默认「数据库」；Oracle / 达梦是「模式」 */
  databaseNoun?: string
  install?: DriverInstall
  installed?: boolean
}

export type TabKind = 'query' | 'table' | 'tool'

/** 工具面板类型（kind === 'tool' 时生效） */
export type ToolKind = 'history' | 'audit' | 'diagnose'

export interface QueryTab {
  id: string
  kind: TabKind
  title: string
  connectionId: string
  database: string
  /** PostgreSQL 用于补全/展示的 schema */
  schema?: string
  /** 表预览标签对应的表名（用于去重） */
  table?: string
  /** 表标签的当前视图：数据 / 结构 */
  view?: 'data' | 'structure'
  /** 表标签用来重新拼 SELECT 的驱动（过滤条件要插在 LIMIT 之前） */
  driver?: DriverId
  /** 表格过滤栏：只存 WHERE 后面的条件 */
  filter?: string
  /** 过滤条件执行失败的原因（保留上一次成功的数据，单独提示） */
  filterError?: string
  /** 工具面板（kind === 'tool'） */
  tool?: ToolKind
  /** 遇错是否停止（默认 false：能执行的都执行，失败的汇总展示） */
  stopOnError?: boolean
  /** 整体事务：脚本要么全成功、要么全部回滚 */
  wrapTransaction?: boolean
  sql: string
  running: boolean
  response?: QueryResponse
  error?: string
  startedAt?: number
  durationMs?: number
  /** 每次执行自增，用于结果子页签的重置 */
  runSeq: number
}

/** 已保存查询（本机数据目录 saved-queries.json） */
export interface SavedQuery {
  id: string
  name: string
  sql: string
  createdAt: number
  updatedAt: number
}

/** 数据库用户（MySQL 是 用户名@主机；PG 只有角色名，host 固定 '%'） */
export interface DbUser {
  name: string
  host: string
  plugin?: string | null
  locked?: boolean
  expired?: boolean
  hasPassword?: boolean
  superUser?: boolean
  sslType?: string
  limits?: {
    maxQueries?: number
    maxUpdates?: number
    maxConnections?: number
    maxUserConnections?: number
  }
  roleAttrs?: Record<string, boolean>
  globalPrivs?: {
    grant?: boolean
    create?: boolean
    drop?: boolean
    alter?: boolean
    select?: boolean
    insert?: boolean
    update?: boolean
    delete?: boolean
  }
}

/** 库级/表级权限一行 */
export interface UserSchemaPrivilege {
  database: string
  table?: string
  privileges: string[]
}

/** 某个用户的完整权限 */
export interface UserGrants {
  name: string
  host: string
  serverPrivileges: string[]
  schemaPrivileges: UserSchemaPrivilege[]
  grants: string[]
  available: { server: string[]; schema: string[] }
  roleAttrs?: Record<string, boolean>
  limits?: DbUser['limits']
  /** 当前账号权限不足，读到的权限信息不完整（Oracle / 达梦） */
  permissionLimited?: boolean
  limitedReason?: string
  /** 当前账号能不能建用户 / 授予系统权限（Oracle） */
  canCreateUser?: boolean
  canGrant?: boolean
}

/** 提交给后端的新建/修改用户表单 */
export interface UserPayload {
  name: string
  host?: string
  originalName?: string
  originalHost?: string
  plugin?: string
  password?: string
  expirePolicy?: 'DEFAULT' | 'NEVER' | 'INTERVAL'
  expireDays?: number
  locked?: boolean
  limits?: DbUser['limits']
  serverPrivileges?: string[]
  schemaPrivileges?: UserSchemaPrivilege[]
}
/* ---------------- SQL 历史 / 审计 ---------------- */

export interface HistoryRecord {
  id: string
  at: number
  kind: string
  sql: string
  database?: string
  connectionName?: string
  driver?: string
  durationMs?: number
  status?: string
  rowCount?: number
  errorMessage?: string | null
  statementCount?: number
}

export interface AuditRecord {
  id: string
  at: number
  op: string
  connectionName?: string
  database?: string
  schema?: string
  table?: string
  summary: string
  detail?: unknown
  affected?: number | null
}

/* ---------------- 诊断 ---------------- */

export interface AnalyzeScanItem {
  table?: string
  accessType?: string
  key?: string | null
  possibleKeys?: unknown
  rowsExamined?: number
  rowsProduced?: number
  filtered?: number
}

export interface AnalysisResult {
  ok: boolean
  available: boolean
  reason?: string
  format?: string
  plan?: unknown
  text?: string[]
  table?: Array<Record<string, unknown>>
  scan?: AnalyzeScanItem[]
  warnings: string[]
}

export interface SlowQueryItem {
  startTime: string | null
  queryTime: number
  lockTime: number
  rowsSent: number
  rowsExamined: number
  database: string
  sql: string
  calls?: number
}

export interface SlowQueryResult {
  ok: boolean
  available: boolean
  reason?: string
  hint?: string
  items?: SlowQueryItem[]
  config?: {
    source?: string
    slowQueryLogFile?: string
    longQueryTime?: string
    /** 慢查询日志当前是否开启（ON / OFF） */
    slowQueryLog?: string
    /** 日志输出方式（FILE / TABLE / FILE,TABLE） */
    logOutput?: string
    note?: string
  }
}

export interface LockTransaction {
  trxId: string
  state: string
  seconds: number
  sessionId: number
  rowsLocked: number
  rowsModified: number
  sql: string
  isolation: string
}

export interface LockSession {
  id: number
  user: string
  host: string
  database: string
  command: string
  seconds: number
  state: string
  sql: string
}

export interface LockWait {
  waitingTrx: string
  blockingTrx: string
  threadId: number
  database: string
  table: string
  index: string
  lockType: string
  lockMode: string
}

export interface LocksResult {
  ok: boolean
  available: boolean
  reason?: string
  transactions: LockTransaction[]
  sessions: LockSession[]
  waits: LockWait[]
  /** 部分数据源读不到时的说明（例如缺 PROCESS 权限） */
  notes?: string[]
  /** 开关类变量的当前值（死锁日志、锁等待超时等） */
  toggles?: Record<string, string>
  summary?: { transactions: number; sessions: number; waits: number }
}

export interface BinlogInfoResult {
  ok: boolean
  available: boolean
  reason?: string
  hint?: string
  /** 没开 binlog 时给出的 my.ini / my.cnf 完整路径（从安装根目录开始） */
  configFile?: string
  config?: { format?: string; rowImage?: string; expireSeconds?: string }
  files?: Array<{ name: string; size: number; encrypted?: string }>
}

export interface BinlogEventsResult {
  ok: boolean
  available: boolean
  file: string
  items?: Array<{ logName: string; pos: number; eventType: string; serverId: number; endPos: number; info: string }>
}
/* ---------------- 自动回滚（按驱动） ---------------- */

/** 回滚来源：MySQL binlog / Oracle LogMiner / 达梦闪回 / SQL Server CDC / SQLite .bak */
export type RollbackSource = 'binlog' | 'logminer' | 'flashback' | 'cdc' | 'backup' | 'none'

export interface RollbackInfoResult {
  ok: boolean
  available: boolean
  source: RollbackSource
  label?: string
  reason?: string
  hint?: string
  /** 可复制的开启步骤（dm.ini / sp_cdc_enable_db /PG 审计触发器示例等） */
  setupSql?: string
  config?: Record<string, string>
  warnings?: string[]
  notes?: string[]
  defaults?: { minutes?: number }
  /** MySQL / MariaDB 的 binlog 文件列表 */
  files?: Array<{ name: string; size: number; encrypted?: string }>
  /** SQLite 的 .bak 备份信息 */
  backup?: { path: string; size: number; mtimeMs: number }
  current?: { path: string; size: number; mtimeMs: number } | null
  canRestoreBackup?: boolean
  /** SQL Server CDC 已捕获的表 */
  tables?: Array<{ schema: string; table: string; captureInstance: string }>
}

export interface RollbackStatement {
  op: 'insert' | 'update' | 'delete'
  sql: string
  table: string
  database: string
  when?: string | null
  scn?: number
  rowId?: string
  transactionId?: string
}

export interface RollbackPreviewResult {
  ok: boolean
  available: boolean
  source?: RollbackSource
  label?: string
  file?: string
  reason?: string
  hint?: string
  message?: string
  statements?: RollbackStatement[]
  warnings?: string[]
  summary?: { events: number; statements: number }
  range?: { start: string | null; stop: string | null }
  binlogPath?: string
  binary?: string
  restoreOnly?: boolean
}

/* ---------------- 导入文件转换 ---------------- */

export type ConvertColumnType = 'text' | 'number' | 'date'
export type ConvertColumnSettingType = 'auto' | ConvertColumnType
export type ConvertFormat = 'sql'

export interface ConvertSheetInfo {
  name: string
  rowCount: number
  colCount: number
  empty: boolean
  suggestedHeaderRow: number
  fixedHeaderRow: number | null
}

export interface ConvertUploadInfo {
  id: string
  fileName: string
  ext: string
  kind: 'excel' | 'text' | 'json'
  size: number
  sheets: ConvertSheetInfo[]
  maxMb?: number
  formats?: string[]
}

export interface ConvertColumnInfo {
  index: number
  name: string
  sourceName: string
  hasHeader: boolean
  inferredType: ConvertColumnType
}

export interface ConvertPreview {
  sheet: string
  headerRow: number
  suggestedHeaderRow: number
  fixedHeaderRow: number | null
  sheetRowCount: number
  totalRows: number
  colCount: number
  columns: ConvertColumnInfo[]
  previewRows: string[][]
  fileNameBase: string
}

export interface ConvertColumnSetting {
  index: number
  type: ConvertColumnSettingType
}

export type ConvertMappingMode = 'source' | 'fixed' | 'omit'

export interface ConvertColumnMapping {
  /** 目标表列名（必须和目标表里的列名一致） */
  target: string
  mode: ConvertMappingMode
  /** mode=source 时：文件列的下标（ConvertColumnInfo.index） */
  sourceIndex?: number
  /** mode=fixed 时：固定值文本；空字符串按 NULL 处理 */
  value?: string
}

export interface ConvertTarget {
  connectionId: string
  database: string
  schema: string
  table: string
}

export interface ConvertRunPayload {
  uploadId: string
  sheet: string
  headerRow: 'auto' | number
  columns: ConvertColumnSetting[]
  mapping: ConvertColumnMapping[]
  target: ConvertTarget
  format: ConvertFormat
}
