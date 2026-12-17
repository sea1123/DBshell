/**
 * 识别 DBShell 自己导出的整库脚本是否完整。
 *
 * 导出脚本的头部写着对象总数，正常结束时末尾还有一行「导出完成」。
 * 如果下载被中断（关闭程序、网络断开、下载取消），文件里可能只有前几张表，
 * 但头部数字还是整个库的——直接导入就会得到「语句全部成功、表却少很多」的假象。
 *
 * 这里只检查 DBShell 自己生成的脚本；用户手写或其它工具导出的 SQL 不参与判断。
 */
export interface DumpCheckResult {
  /** 是否是 DBShell 整库导出的脚本 */
  detected: boolean
  /** 头部声明的表 / 视图数量 */
  declaredTables: number
  declaredViews: number
  /** 正文里实际找到的表 / 视图数量 */
  actualTables: number
  actualViews: number
  /** 末尾是否有「导出完成」标记 */
  finished: boolean
  /** 导出中断的原因（如果有） */
  interrupted: string | null
  /** 是否明显不完整，需要用户确认后才能导入 */
  incomplete: boolean
  /** 给用户看的一句话说明 */
  summary: string
}

const HEADER = /^-- 内容：(\d+)\s*张表，(\d+)\s*个视图，(\d+)\s*个函数\/存储过程，(\d+)\s*个触发器/m
const FINISHED = /^-- 导出完成：/m
const INTERRUPTED = /^-- 导出中断：(.*)$/m
const TABLE_MARK = /^-- ---------- 表 /gm
const VIEW_MARK = /^-- ---------- 视图 /gm

function countMatches(text: string, pattern: RegExp): number {
  return (text.match(pattern) || []).length
}

export function inspectDumpScript(content: string): DumpCheckResult {
  const text = String(content || '')
  const empty: DumpCheckResult = {
    detected: false,
    declaredTables: 0,
    declaredViews: 0,
    actualTables: 0,
    actualViews: 0,
    finished: false,
    interrupted: null,
    incomplete: false,
    summary: '',
  }

  if (!text.trimStart().startsWith('-- DBShell 整库导出')) return empty

  const head = HEADER.exec(text)
  if (!head) return empty

  const declaredTables = Number(head[1])
  const declaredViews = Number(head[2])
  const actualTables = countMatches(text, TABLE_MARK)
  const actualViews = countMatches(text, VIEW_MARK)
  const finished = FINISHED.test(text)
  const interruptedMatch = INTERRUPTED.exec(text)
  const interrupted = interruptedMatch ? interruptedMatch[1].trim() : null

  const missingObjects = actualTables < declaredTables || actualViews < declaredViews
  const incomplete = Boolean(interrupted) || !finished || missingObjects

  let summary = ''
  if (interrupted) {
    summary = `导出中断：${interrupted}`
  } else if (missingObjects || !finished) {
    const rest = finished ? '' : '，并且没有「导出完成」标记'
    summary = `头部声明 ${declaredTables} 张表、${declaredViews} 个视图，脚本正文只有 ${actualTables} 张表、${actualViews} 个视图${rest}`
  }

  return {
    detected: true,
    declaredTables,
    declaredViews,
    actualTables,
    actualViews,
    finished,
    interrupted,
    incomplete,
    summary,
  }
}
