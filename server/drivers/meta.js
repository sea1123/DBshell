/**
 * 驱动元数据的公共定义。
 *
 * 每个驱动模块导出 `meta`，由这里给出统一的 form / capabilities / install 结构，
 * 前端据此渲染连接表单、决定哪些按钮可用、以及提示“需另装驱动”。
 */

/** 能力标记：前端按它禁用入口，后端缺方法时统一返回 501 */
export const CAPABILITY = {
  QUERY: 'query',
  BROWSE: 'browse',
  EDIT: 'edit',
  DDL: 'ddl',
  /** 新建 / 删除数据库（只有实现了这两个方法的驱动才声明，侧栏菜单据此显示） */
  CREATE_DATABASE: 'createDatabase',
  DROP_DATABASE: 'dropDatabase',
  INDEX: 'index',
  USERS: 'users',
  ROUTINES: 'routines',
  DIAGNOSE: 'diagnose',
  BINLOG: 'binlog',
  /** 自动回滚：按驱动实现（binlog / LogMiner / 闪回 / CDC / 备份恢复） */
  ROLLBACK: 'rollback',
  EXPORT: 'export',
}

/** 常用能力组合 */
export const NETWORK_CAPABILITIES = [
  CAPABILITY.QUERY,
  CAPABILITY.BROWSE,
  CAPABILITY.EDIT,
  CAPABILITY.DDL,
  CAPABILITY.INDEX,
  CAPABILITY.USERS,
  CAPABILITY.ROUTINES,
  CAPABILITY.DIAGNOSE,
  CAPABILITY.ROLLBACK,
  CAPABILITY.EXPORT,
]

const NETWORK_FIELDS = [
  { key: 'host', label: '主机', placeholder: '127.0.0.1', required: true, span: 1 },
  { key: 'port', label: '端口', kind: 'number', required: true, span: 1 },
  { key: 'user', label: '用户名', required: true, span: 1 },
  { key: 'password', label: '密码', kind: 'password', span: 1 },
  { key: 'database', label: '默认数据库（可选）', placeholder: '留空则连接后再选库', span: 2 },
]

/**
 * 主机型数据库的连接字段。
 * 不同库对 database 的叫法不一样（Oracle 是服务名/SID），用参数覆盖文案。
 */
export function networkForm({
  hostPlaceholder = '127.0.0.1',
  databaseLabel = '默认数据库（可选）',
  databasePlaceholder = '留空则连接后再选库',
} = {}) {
  return {
    kind: 'network',
    fields: NETWORK_FIELDS.map((field) => {
      if (field.key === 'host') return { ...field, placeholder: hostPlaceholder }
      if (field.key === 'database') return { ...field, label: databaseLabel, placeholder: databasePlaceholder }
      return { ...field }
    }),
  }
}

/** 文件型数据库的连接字段（SQLite / DuckDB 等） */
export function fileForm({ label = '数据库文件', placeholder = '选择或填写数据库文件路径' } = {}) {
  return {
    kind: 'file',
    fields: [{ key: 'file', label, kind: 'file', required: true, span: 2, placeholder }],
  }
}

/** 内置驱动：随安装包发布 */
export const BUILTIN_INSTALL = { type: 'builtin' }

/**
 * 需要用户自装的驱动（例如达梦 dmdb，许可证禁止随安装包分发）。
 * @param {string} pkg npm 包名
 * @param {string} hint 给用户看的安装说明
 */
export function moduleInstall(pkg, hint) {
  return { type: 'module', package: pkg, dir: 'drivers', hint }
}
