export class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message)
    this.status = status
    this.extra = extra
  }
}

const FRIENDLY = {
  ECONNREFUSED: '连接被拒绝：目标地址没有在监听（检查主机/端口，或数据库是否已启动）',
  ENOTFOUND: '主机名无法解析（检查主机地址拼写）',
  EHOSTUNREACH: '主机不可达（检查网络或防火墙）',
  ETIMEDOUT: '连接超时（检查网络、防火墙，或数据库是否允许远程连接）',
  ECONNRESET: '连接被重置（可能是服务端主动断开或中间设备拦截）',
  ER_ACCESS_DENIED_ERROR: '用户名或密码不正确',
  ER_DBACCESS_DENIED_ERROR: '该用户没有访问此数据库的权限',
  ER_BAD_DB_ERROR: '数据库不存在',
  ER_NO_SUCH_TABLE: '表不存在',
  ER_PARSE_ERROR: 'SQL 语法错误',
  ER_NOT_SUPPORTED_AUTH_MODE: '服务端认证方式不受支持（MySQL 8 请确认使用 caching_sha2_password 且驱动版本足够）',
  ER_CON_COUNT_ERROR: '连接数已达上限',
  '28P01': '密码认证失败',
  '28000': '认证失败（检查用户名、pg_hba.conf 与来源地址）',
  '3D000': '数据库不存在',
  '42501': '权限不足',
  '42P01': '表不存在',
  '42601': 'SQL 语法错误',
  '57014': '查询被取消（通常是执行超时）',
  '53300': '连接数已达上限',
  PROTOCOL_CONNECTION_LOST: '连接已断开（服务端关闭了连接）',
}

/** 把驱动抛出的原始错误整理成前端能直接展示的结构 */
export function normalizeDbError(err) {
  const code = err?.code ?? err?.sqlState ?? err?.code
  const message = (code && FRIENDLY[code]) || err?.message || '未知错误'
  return {
    message,
    detail: err?.sqlMessage || err?.message || '',
    code: err?.code || undefined,
    sqlState: err?.sqlState || err?.code || undefined,
    errno: typeof err?.errno === 'number' ? err.errno : undefined,
    position: typeof err?.position === 'number' ? err.position : undefined,
    hint: err?.hint || undefined,
  }
}