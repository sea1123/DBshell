/**
 * 导入文件转换核心 / 接口测试（不依赖浏览器、不碰真实数据库）：
 *   1. xlsx / xls 解析、工作表识别、表头自动识别、前导零 / 日期 / 引号 / 换行；
 *   2. 只输出 SQL：按目标表列映射生成 INSERT（文件列 / 固定值 / 省略列），多种方言；
 *   3. 上传 / 预览 / 生成 / 错误路径接口；
 *   4. 直接导入：目标表列映射后的行 + /api/rows/insert-many 写入临时 SQLite 已有表；
 *      生成的 SQL 直接执行进临时 SQLite，核实「能直接导入选择的表」。
 *
 * 用法：node scripts/test-file-convert.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import * as XLSX from 'xlsx'
import initSqlJs from 'sql.js'
import {
  ConvertError,
  convertRowsForImport,
  isTemporalTargetColumn,
  parseUploadFile,
  previewUpload,
  runConversion,
} from '../server/convert.js'

const ROOT = path.resolve('.')
const PORT = Number(process.env.PORT || 3142)
const BASE = `http://127.0.0.1:${PORT}`
const failures = []
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function check(ok, message) {
  console.log(`   ${ok ? '✓' : '✗'} ${message}`)
  if (!ok) failures.push(message)
}

function expectConvertError(fn, pattern, message) {
  try {
    fn()
    check(false, message)
  } catch (err) {
    check(err instanceof ConvertError && pattern.test(err.message), `${message}（${err.message}）`)
  }
}

function buildWorkbook() {
  const wb = XLSX.utils.book_new()
  const sheet1 = [['', 'EXAM_BODYS_CODE', 'EXAM_BODYS_NAME']]
  for (let i = 1; i <= 100; i += 1) {
    sheet1.push([i, String(i).padStart(3, '0'), `部位${i}`])
  }
  const ws1 = XLSX.utils.aoa_to_sheet(sheet1)
  // 把第一条编码改成「数值 48 + 格式 000」：显示值 048，读取时必须保住前导零
  ws1.B2 = { t: 'n', v: 48, z: '000' }
  XLSX.utils.book_append_sheet(wb, ws1, 'Sheet1')
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([]), 'Sheet2')
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.aoa_to_sheet([
      ['数坤体检套餐C 项目诊断ICD-10编码对照表（常见诊断）'],
      ['序号', '项目分类', '项目名称', '诊断编码', '诊断名称'],
      ['1', '体格检查', '一般检查', 'I10；R03.0', '高血压'],
      ['2', '检验项目', '血常规', 'D64.9', '贫血'],
    ]),
    '带标题行',
  )
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.aoa_to_sheet([
      ['名称', '数量', '日期', '编码', '备注'],
      ['A', 12, new Date(2024, 0, 2), '00123', '含,逗号'],
      ['B', 3.5, new Date(2024, 0, 2, 13, 45, 0), '00045', "O'Brien"],
      ['C', 7, new Date(2024, 11, 31), 6, 'line1\nline2'],
      ['D', 8, new Date(2024, 11, 31), '6', '含"引号"'],
    ]),
    '类型混合',
  )
  return wb
}

/** 源文件列设置：只带下标和读取类型（列名以目标表为准） */
function sourceColumns(preview, overrides = {}) {
  return preview.columns.map((column) => ({
    index: column.index,
    type: overrides[column.index] || 'auto',
  }))
}

/** 模拟 listColumns 读到的目标表：id 自增、user_id 必填、created_at 有默认值 */
const TARGET_COLUMNS = [
  { name: 'id', dataType: 'bigint', nullable: false, default: null, key: 'PRI', extra: 'auto_increment' },
  { name: 'user_id', dataType: 'bigint', nullable: false, default: null },
  { name: 'EXAM_BODYS_CODE', dataType: 'varchar(50)', nullable: false, default: null },
  { name: 'EXAM_BODYS_NAME', dataType: 'varchar(255)', nullable: true, default: null },
  { name: 'created_at', dataType: 'datetime', nullable: false, default: 'CURRENT_TIMESTAMP' },
]

/** 目标表列 ← 文件列 / 固定值 / 省略 */
const MAPPING = [
  { target: 'id', mode: 'omit' },
  { target: 'user_id', mode: 'fixed', value: '7' },
  { target: 'EXAM_BODYS_CODE', mode: 'source', sourceIndex: 1 },
  { target: 'EXAM_BODYS_NAME', mode: 'source', sourceIndex: 2 },
  { target: 'created_at', mode: 'omit' },
]

function sqlOptions(preview, extra = {}) {
  return {
    sheet: 'Sheet1',
    headerRow: 'auto',
    columns: sourceColumns(preview),
    mapping: MAPPING,
    targetColumns: TARGET_COLUMNS,
    format: 'sql',
    dialect: 'mysql',
    table: 'exam_body_part',
    schema: 'cloud',
    ...extra,
  }
}

async function waitServer() {
  for (let i = 0; i < 100; i += 1) {
    try {
      const res = await fetch(`${BASE}/api/meta`)
      if (res.ok) return
    } catch {
      /* 还没起来 */
    }
    await sleep(150)
  }
  throw new Error('临时服务没有在 15 秒内启动')
}

async function api(pathname, method = 'GET', body) {
  const res = await fetch(`${BASE}${pathname}`, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    json = null
  }
  return { status: res.status, json, text, headers: res.headers }
}

async function upload(fileName, buffer) {
  const res = await fetch(`${BASE}/api/convert/uploads?fileName=${encodeURIComponent(fileName)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: buffer,
  })
  const text = await res.text()
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    json = null
  }
  return { status: res.status, json, text }
}

function coreTests(workbook) {
  console.log('一、核心解析与输出')
  const xlsxBuffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' })
  const uploadXlsx = parseUploadFile('病理部位.xlsx', xlsxBuffer)
  check(uploadXlsx.kind === 'excel', 'xlsx 识别为 Excel 工作簿')
  check(uploadXlsx.sheets.length === 4, '读取到 4 个工作表')
  check(uploadXlsx.sheets.find((sheet) => sheet.name === 'Sheet2')?.empty === true, '空工作表标记为空')
  check(uploadXlsx.sheets.find((sheet) => sheet.name === '带标题行')?.suggestedHeaderRow === 2, '标题行之后自动识别到第 2 行表头')

  const preview1 = previewUpload(uploadXlsx, { sheetName: 'Sheet1', headerRow: 'auto' })
  check(preview1.headerRow === 1 && preview1.totalRows === 100, 'Sheet1：表头第 1 行，100 行数据')
  check(preview1.columns[0].hasHeader === false && preview1.columns[0].name === 'col_1', '无表头首列命名为 col_1 并标记无表头')
  check(preview1.columns[1].inferredType === 'text', '编码列推断为文本（保住前导零）')
  check(preview1.columns[0].inferredType === 'number', '序号列推断为数字')
  check(preview1.previewRows[0][1] === '048', '数值格式 000 → 读取为文本 048')
  check(
    preview1.previewRows[1][1] === '002' &&
      preview1.previewRows.length === 20 &&
      preview1.previewRows[19][2] === '部位20',
    '数据行顺序和内容正确（预览前 20 行）',
  )
  check(preview1.fileNameBase === '病理部位_Sheet1', '默认输出文件名包含源文件名和工作表名')

  const noHeader = previewUpload(uploadXlsx, { sheetName: 'Sheet1', headerRow: 0 })
  check(noHeader.headerRow === 0 && noHeader.columns[0].name === 'col_1' && noHeader.totalRows === 101, '无表头模式：第一行也当数据，共 101 行')

  const previewTitle = previewUpload(uploadXlsx, { sheetName: '带标题行', headerRow: 'auto' })
  check(previewTitle.headerRow === 2 && previewTitle.totalRows === 2, '带标题行工作表：使用第 2 行作为表头，2 行数据')
  check(previewTitle.columns[0].name === '序号' && previewTitle.columns[3].name === '诊断编码', '表头列名读取正确')

  const previewMixed = previewUpload(uploadXlsx, { sheetName: '类型混合', headerRow: 'auto' })
  check(previewMixed.columns[1].inferredType === 'number' && previewMixed.columns[2].inferredType === 'date', '数量列推断为数字、日期列推断为日期')
  check(previewMixed.previewRows[0][2] === '2024-01-02', '日期格式化为 YYYY-MM-DD')
  check(previewMixed.previewRows[1][2] === '2024-01-02 13:45:00', '带时间的日期保留时间')
  check(previewMixed.previewRows[2][3] === '6', '数字编码按文本原样读取')

  const previewEmpty = previewUpload(uploadXlsx, { sheetName: 'Sheet2', headerRow: 'auto' })
  check(previewEmpty.totalRows === 0 && previewEmpty.columns.length === 0, '空工作表预览为空')
  expectConvertError(
    () =>
      runConversion(uploadXlsx, {
        sheet: 'Sheet2',
        headerRow: 'auto',
        columns: [],
        mapping: MAPPING,
        targetColumns: TARGET_COLUMNS,
        format: 'sql',
        dialect: 'mysql',
        table: 'exam_body_part',
      }),
    /没有数据行|缺少列配置|至少选择一列/,
    '空工作表转换被拒绝',
  )

  // .xls（BIFF8）同样能读
  const xlsBuffer = XLSX.write(workbook, { type: 'buffer', bookType: 'biff8' })
  const uploadXls = parseUploadFile('病理部位.xls', xlsBuffer)
  const previewXls = previewUpload(uploadXls, { sheetName: 'Sheet1', headerRow: 'auto' })
  check(uploadXls.kind === 'excel' && previewXls.totalRows === 100 && previewXls.previewRows[0][1] === '048', 'xls：同样解析出 100 行并保住 048')

  // CSV / JSON 输入走同一条流水线
  const csvUpload = parseUploadFile(
    '检验子项.csv',
    Buffer.from('\uFEFF序号,编码,名称\r\n1,048,涎腺\r\n2,002,网膜\r\n', 'utf8'),
  )
  const csvPreview = previewUpload(csvUpload, { sheetName: 'Sheet1', headerRow: 'auto' })
  check(
    csvUpload.kind === 'text' && csvPreview.headerRow === 1 && csvPreview.totalRows === 2,
    'CSV：自动识别首个表头行，2 行数据',
  )
  check(
    csvPreview.columns.map((column) => column.inferredType).join(',') === 'number,text,text' &&
      csvPreview.previewRows[0][1] === '048',
    'CSV：类型推断正确并保住前导零 048',
  )
  const csvSql = runConversion(csvUpload, {
    sheet: 'Sheet1',
    headerRow: 'auto',
    columns: sourceColumns(csvPreview),
    mapping: [
      { target: 'seq', mode: 'source', sourceIndex: 0 },
      { target: 'code', mode: 'source', sourceIndex: 1 },
    ],
    targetColumns: [
      { name: 'seq', dataType: 'int', nullable: false, default: null },
      { name: 'code', dataType: 'varchar(10)', nullable: false, default: null },
    ],
    format: 'sql',
    dialect: 'mysql',
    table: 'csv_target',
  })
  check(
    csvSql.content.startsWith("INSERT INTO `csv_target` (`seq`, `code`) VALUES (1, '048'), (2, '002');"),
    'CSV → SQL：按目标表列顺序映射文件列，数字为数字、编码为字符串',
  )

  const jsonUpload = parseUploadFile(
    'dict.json',
    Buffer.from(
      JSON.stringify([
        { CODE: '048', NAME: '涎腺', QTY: 2 },
        { CODE: '006', NAME: '网膜', QTY: 1 },
      ]),
      'utf8',
    ),
  )
  const jsonPreview = previewUpload(jsonUpload, { sheetName: 'Sheet1', headerRow: 'auto' })
  check(
    jsonUpload.kind === 'json' &&
      jsonPreview.fixedHeaderRow === 1 &&
      jsonPreview.totalRows === 2 &&
      jsonPreview.columns.map((column) => column.name).join(',') === 'CODE,NAME,QTY',
    'JSON：字段名作为固定表头，2 行数据',
  )
  check(jsonPreview.columns[2].inferredType === 'number' && jsonPreview.previewRows[0][0] === '048', 'JSON：字段类型推断正确')
  const jsonSql = runConversion(jsonUpload, {
    sheet: 'Sheet1',
    headerRow: 'auto',
    columns: sourceColumns(jsonPreview),
    mapping: [
      { target: 'code', mode: 'source', sourceIndex: 0 },
      { target: 'name', mode: 'source', sourceIndex: 1 },
      { target: 'qty', mode: 'source', sourceIndex: 2 },
    ],
    targetColumns: [
      { name: 'code', dataType: 'varchar(10)', nullable: false, default: null },
      { name: 'name', dataType: 'varchar(50)', nullable: true, default: null },
      { name: 'qty', dataType: 'int', nullable: true, default: null },
    ],
    format: 'sql',
    dialect: 'mysql',
    table: 'dict_target',
  })
  check(jsonSql.content.includes("('048', '涎腺', 2)"), 'JSON → SQL：字段类型和值正确')

  /* ---- SQL 输出：目标表列映射 ---- */
  const sqlMysql = runConversion(uploadXlsx, sqlOptions(preview1))
  check(
    sqlMysql.content.startsWith(
      "INSERT INTO `cloud`.`exam_body_part` (`user_id`, `EXAM_BODYS_CODE`, `EXAM_BODYS_NAME`) VALUES (7, '048', '部位1')",
    ),
    'MySQL：库名+表名反引号，按目标表列顺序，固定值 user_id=7 写进必填列',
  )
  check(sqlMysql.content.includes("(7, '100', '部位100')"), 'SQL：包含末尾行，固定值每行都有')
  check((sqlMysql.content.match(/INSERT INTO/g) || []).length === 1, 'MySQL：100 行合并为一条多行 INSERT')
  check(sqlMysql.content.trimEnd().endsWith(';'), 'SQL 以分号结束')
  check(
    !sqlMysql.content.includes('`id`') && !sqlMysql.content.includes('created_at'),
    '省略的自增列 / 默认值列不出现在 INSERT 列清单里',
  )
  check(sqlMysql.fileName === '病理部位_Sheet1.sql', '输出文件名为 .sql')

  const sqlPg = runConversion(uploadXlsx, sqlOptions(preview1, { dialect: 'postgres', schema: 'public' }))
  check(
    sqlPg.content.startsWith('INSERT INTO "public"."exam_body_part" ("user_id", "EXAM_BODYS_CODE", "EXAM_BODYS_NAME") VALUES (7, \'048\', \'部位1\')'),
    'PostgreSQL：模式+表名双引号标识符',
  )

  const sqlMssql = runConversion(uploadXlsx, sqlOptions(preview1, { dialect: 'mssql', schema: 'dbo' }))
  check(
    sqlMssql.content.startsWith("INSERT INTO [dbo].[exam_body_part] ([user_id], [EXAM_BODYS_CODE], [EXAM_BODYS_NAME]) VALUES (7, '048', '部位1')"),
    'SQL Server：方括号标识符',
  )

  const sqlOracle = runConversion(uploadXlsx, sqlOptions(preview1, { dialect: 'oracle', schema: 'HR' }))
  check((sqlOracle.content.match(/INSERT INTO/g) || []).length === 100, 'Oracle：逐行 INSERT（100 条）')
  check(
    sqlOracle.content.startsWith('INSERT INTO "HR"."exam_body_part" ("user_id", "EXAM_BODYS_CODE", "EXAM_BODYS_NAME") VALUES (7, \'048\', \'部位1\');'),
    'Oracle：模式+表名双引号，每条语句独立结束',
  )

  const rows = convertRowsForImport(uploadXlsx, sqlOptions(preview1))
  check(
    rows.columns.join(',') === 'user_id,EXAM_BODYS_CODE,EXAM_BODYS_NAME' &&
      rows.rows.length === 100 &&
      rows.rows[0][0] === 7 &&
      rows.rows[0][1] === '048' &&
      rows.rows[0][2] === '部位1',
    '直接导入用行：列名与值就是映射后的目标列和值',
  )

  // 固定值的引号转义与类型转换
  const fixedSql = runConversion(uploadXlsx, {
    sheet: 'Sheet1',
    headerRow: 'auto',
    columns: sourceColumns(preview1),
    mapping: [
      { target: 'code', mode: 'source', sourceIndex: 1 },
      { target: 'note', mode: 'fixed', value: "O'Brien" },
      { target: 'active', mode: 'fixed', value: 'true' },
    ],
    targetColumns: [
      { name: 'code', dataType: 'varchar(20)', nullable: false, default: null },
      { name: 'note', dataType: 'text', nullable: true, default: null },
      { name: 'active', dataType: 'boolean', nullable: false, default: null },
    ],
    format: 'sql',
    dialect: 'postgres',
    table: 't_fixed',
  })
  check(
    fixedSql.content.startsWith(`INSERT INTO "t_fixed" ("code", "note", "active") VALUES ('048', 'O''Brien', 'true')`),
    '固定值：字符串单引号转义；PostgreSQL boolean 保留字符串让数据库按 boolean 解析',
  )
  const fixedMysqlBool = runConversion(uploadXlsx, {
    sheet: 'Sheet1',
    headerRow: 'auto',
    columns: sourceColumns(preview1),
    mapping: [
      { target: 'code', mode: 'source', sourceIndex: 1 },
      { target: 'active', mode: 'fixed', value: 'true' },
    ],
    targetColumns: [
      { name: 'code', dataType: 'varchar(20)', nullable: false, default: null },
      { name: 'active', dataType: 'tinyint(1)', nullable: false, default: null },
    ],
    format: 'sql',
    dialect: 'mysql',
    table: 't_bool',
  })
  check(
    fixedMysqlBool.content.startsWith("INSERT INTO `t_bool` (`code`, `active`) VALUES ('048', 1)"),
    '固定值：MySQL tinyint(1) 的 true 按 1 输出',
  )

  // 源列读取类型覆盖：数字列改成文本后按字符串输出
  const mixedOptions = {
    sheet: '类型混合',
    headerRow: 'auto',
    mapping: [{ target: 'qty', mode: 'source', sourceIndex: 1 }],
    targetColumns: [{ name: 'qty', dataType: 'varchar(20)', nullable: false, default: null }],
    format: 'sql',
    dialect: 'mysql',
    table: 't_mixed',
  }
  const mixedAuto = runConversion(uploadXlsx, { ...mixedOptions, columns: sourceColumns(previewMixed) })
  check(mixedAuto.content.startsWith('INSERT INTO `t_mixed` (`qty`) VALUES (12), (3.5), (7), (8);'), '源列自动类型：数字保持数字')
  const quantityAsText = sourceColumns(previewMixed, { 1: 'text' })
  const mixedText = runConversion(uploadXlsx, { ...mixedOptions, columns: quantityAsText })
  check(mixedText.content.startsWith("INSERT INTO `t_mixed` (`qty`) VALUES ('12'), ('3.5'), ('7'), ('8');"), '源列改为文本后，数字按字符串输出')
  const mixedQuote = runConversion(uploadXlsx, {
    sheet: '类型混合',
    headerRow: 'auto',
    columns: sourceColumns(previewMixed),
    mapping: [{ target: 'note', mode: 'source', sourceIndex: 4 }],
    targetColumns: [{ name: 'note', dataType: 'text', nullable: true, default: null }],
    format: 'sql',
    dialect: 'mysql',
    table: 't_mixed',
  })
  check(
    mixedQuote.content.includes("'O''Brien'") && /'line1\nline2'/.test(mixedQuote.content),
    'SQL：单引号转义，换行保留在字符串里',
  )

  // 必填列校验
  expectConvertError(
    () =>
      runConversion(uploadXlsx, sqlOptions(preview1, { mapping: MAPPING.map((item) => (item.target === 'user_id' ? { target: 'user_id', mode: 'omit' } : item)) })),
    /必填列还没有提供值.*user_id/,
    '必填列用户没有映射也没有固定值被拒绝',
  )
  expectConvertError(
    () =>
      runConversion(
        uploadXlsx,
        sqlOptions(preview1, { mapping: MAPPING.map((item) => (item.target === 'user_id' ? { target: 'user_id', mode: 'fixed', value: '  ' } : item)) }),
      ),
    /必填列还没有提供值.*user_id/,
    '必填列固定值留空被拒绝',
  )
  expectConvertError(
    () =>
      runConversion(
        uploadXlsx,
        sqlOptions(preview1, {
          targetColumns: [...TARGET_COLUMNS, { name: 'full_name', dataType: 'varchar(100)', nullable: false, default: null }],
        }),
      ),
    /必填列还没有提供值.*full_name/,
    '新增必填列没有映射时被拒绝',
  )
  expectConvertError(
    () =>
      runConversion(
        uploadXlsx,
        sqlOptions(preview1, {
          targetColumns: [
            { name: 'id', dataType: 'bigint', nullable: false, default: null, extra: 'auto_increment' },
            { name: 'user_id', dataType: 'bigint', nullable: false, default: null },
            { name: 'EXAM_BODYS_CODE', dataType: 'varchar(50)', nullable: false, default: null },
            { name: 'EXAM_BODYS_NAME', dataType: 'varchar(255)', nullable: true, default: null },
            { name: 'created_at', dataType: 'datetime', nullable: false, default: 'CURRENT_TIMESTAMP' },
            { name: 'generated_col', dataType: 'varchar(10)', nullable: true, default: null, extra: 'STORED GENERATED' },
          ],
          mapping: [...MAPPING, { target: 'generated_col', mode: 'source', sourceIndex: 1 }],
        }),
      ),
    /自动生成.*不能写入/,
    '自动生成列不能被写入',
  )
  // MySQL 的 DEFAULT_GENERATED（时间列默认值）不是生成列，可以映射
  const defaultGeneratedSql = runConversion(uploadXlsx, {
    sheet: 'Sheet1',
    headerRow: 'auto',
    columns: sourceColumns(preview1),
    mapping: [
      { target: 'EXAM_BODYS_CODE', mode: 'source', sourceIndex: 1 },
      { target: 'ts', mode: 'omit' },
    ],
    targetColumns: [
      { name: 'EXAM_BODYS_CODE', dataType: 'varchar(50)', nullable: false, default: null },
      { name: 'ts', dataType: 'timestamp', nullable: false, default: 'CURRENT_TIMESTAMP', extra: 'DEFAULT_GENERATED on update CURRENT_TIMESTAMP' },
    ],
    format: 'sql',
    dialect: 'mysql',
    table: 't_ts',
  })
  check(
    defaultGeneratedSql.content.startsWith('INSERT INTO `t_ts` (`EXAM_BODYS_CODE`) VALUES (\'048\')'),
    'DEFAULT_GENERATED 时间默认列不算生成列，可省略',
  )

  // 必填时间列留空：默认使用当前时间（date 只给日期、time 只给时间）
  const timeOptions = {
    sheet: 'Sheet1',
    headerRow: 'auto',
    columns: sourceColumns(preview1),
    mapping: [
      { target: 'code', mode: 'source', sourceIndex: 1 },
      { target: 'event_time', mode: 'omit' },
      { target: 'event_date', mode: 'fixed', value: '  ' },
      { target: 'event_clock', mode: 'omit' },
    ],
    targetColumns: [
      { name: 'code', dataType: 'varchar(20)', nullable: false, default: null },
      { name: 'event_time', dataType: 'datetime', nullable: false, default: null },
      { name: 'event_date', dataType: 'date', nullable: false, default: null },
      { name: 'event_clock', dataType: 'time', nullable: false, default: null },
    ],
    format: 'sql',
    dialect: 'mysql',
    table: 't_now',
  }
  const timeSql = runConversion(uploadXlsx, timeOptions)
  const timeMatch = timeSql.content.match(
    /^INSERT INTO `t_now` \(`code`, `event_time`, `event_date`, `event_clock`\) VALUES \('048', '(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})', '(\d{4}-\d{2}-\d{2})', '(\d{2}:\d{2}:\d{2})'\)/,
  )
  const now = new Date()
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  check(
    Boolean(timeMatch) && timeMatch[2] === today,
    '必填时间列留空：datetime / date / time 自动使用当前日期时间',
  )
  const timeRows = convertRowsForImport(uploadXlsx, timeOptions)
  check(
    timeRows.columns.join(',') === 'code,event_time,event_date,event_clock' &&
      /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(String(timeRows.rows[0][1])) &&
      /^\d{4}-\d{2}-\d{2}$/.test(String(timeRows.rows[0][2])) &&
      /^\d{2}:\d{2}:\d{2}$/.test(String(timeRows.rows[0][3])),
    '直接导入用行：必填时间列同样带当前时间值',
  )
  check(isTemporalTargetColumn({ dataType: 'timestamp(6) with time zone' }), '时间类型识别支持带精度 / 时区的写法')

  // 可空列与 NULL
  const gapUpload = parseUploadFile('gap.csv', Buffer.from('A,B\n1,\n2,x\n', 'utf8'))
  const gapPreview = previewUpload(gapUpload, { sheetName: 'Sheet1', headerRow: 'auto' })
  const gapBase = {
    sheet: 'Sheet1',
    headerRow: 'auto',
    columns: sourceColumns(gapPreview),
    mapping: [
      { target: 'a', mode: 'source', sourceIndex: 0 },
      { target: 'b', mode: 'source', sourceIndex: 1 },
    ],
    format: 'sql',
    dialect: 'mysql',
    table: 't_gap',
  }
  expectConvertError(
    () =>
      runConversion(gapUpload, {
        ...gapBase,
        targetColumns: [
          { name: 'a', dataType: 'int', nullable: false, default: null },
          { name: 'b', dataType: 'varchar(10)', nullable: false, default: null },
        ],
      }),
    /第 1 行在列「b」没有值/,
    '非空列映射到空单元格被拒绝并指出行号',
  )
  const gapNullable = runConversion(gapUpload, {
    ...gapBase,
    targetColumns: [
      { name: 'a', dataType: 'int', nullable: false, default: null },
      { name: 'b', dataType: 'varchar(10)', nullable: true, default: null },
    ],
  })
  check(gapNullable.content.includes('(1, NULL)') && gapNullable.content.includes("(2, 'x')"), '可空列的空单元格输出 NULL')
  expectConvertError(
    () =>
      runConversion(gapUpload, {
        ...gapBase,
        mapping: [
          { target: 'a', mode: 'source', sourceIndex: 0 },
          { target: 'b', mode: 'fixed', value: '' },
        ],
        targetColumns: [
          { name: 'a', dataType: 'int', nullable: false, default: null },
          { name: 'b', dataType: 'varchar(10)', nullable: false, default: '默认值' },
        ],
      }),
    /不允许 NULL/,
    '非空列映射了空固定值（NULL）被拒绝',
  )

  // 映射本身的各种错误
  expectConvertError(
    () => runConversion(uploadXlsx, sqlOptions(preview1, { targetColumns: [] })),
    /缺少目标表列信息/,
    '缺少目标表列被拒绝',
  )
  expectConvertError(
    () => runConversion(uploadXlsx, sqlOptions(preview1, { mapping: [] })),
    /缺少列映射/,
    '缺少列映射被拒绝',
  )
  expectConvertError(
    () => runConversion(uploadXlsx, sqlOptions(preview1, { mapping: [{ target: 'no_such_col', mode: 'source', sourceIndex: 1 }] })),
    /目标表没有列/,
    '映射到目标表不存在的列被拒绝',
  )
  expectConvertError(
    () => runConversion(uploadXlsx, sqlOptions(preview1, { mapping: [...MAPPING, { target: 'user_id', mode: 'fixed', value: '8' }] })),
    /重复映射/,
    '同一目标列映射两次被拒绝',
  )
  expectConvertError(
    () => runConversion(uploadXlsx, sqlOptions(preview1, { mapping: [{ target: 'user_id', mode: 'source', sourceIndex: 99 }] })),
    /文件列不存在/,
    '映射到不存在的文件列被拒绝',
  )
  expectConvertError(
    () => runConversion(uploadXlsx, sqlOptions(preview1, { mapping: MAPPING.map((item) => ({ ...item, mode: item.mode === 'omit' ? 'omit' : 'fixed', value: '' })) })),
    /至少为一列|必填列/,
    '一列都不提供被拒绝',
  )
  expectConvertError(
    () => runConversion(uploadXlsx, sqlOptions(preview1, { format: 'csv' })),
    /不支持的输出格式/,
    'CSV 输出格式已移除',
  )
  expectConvertError(
    () => runConversion(uploadXlsx, sqlOptions(preview1, { format: 'xml' })),
    /不支持的输出格式/,
    '不支持的输出格式被拒绝',
  )
  expectConvertError(
    () => runConversion(uploadXlsx, sqlOptions(preview1, { table: '' })),
    /目标表/,
    '缺少目标表被拒绝',
  )
  expectConvertError(
    () => runConversion(uploadXlsx, sqlOptions(preview1, { dialect: 'nosql' })),
    /不支持的 SQL 方言/,
    '不支持的 SQL 方言被拒绝',
  )
  check(uploadXlsx.sheets.every((sheet) => sheet.rowCount >= 0), '工作表元数据完整')
  expectConvertError(() => parseUploadFile('x.txt', Buffer.from('a,b')), /不支持的文件格式/, '不支持的上传格式被拒绝')
  expectConvertError(() => parseUploadFile('empty.csv', Buffer.alloc(0)), /文件是空的/, '空文件被拒绝')
}

async function apiTests(workbook) {
  console.log('二、接口与直接导入')
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbshell-convert-'))
  const sqliteFile = path.join(dataDir, 'convert.db')
  const require = createRequire(import.meta.url)
  const wasm = path.join(path.dirname(require.resolve('sql.js')), 'sql-wasm.wasm')
  const SQL = await initSqlJs({ locateFile: () => wasm })
  const seed = new SQL.Database()
  for (const table of ['exam_body_part', 'exam_body_part_rows']) {
    seed.run(`CREATE TABLE ${table} (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      EXAM_BODYS_CODE TEXT NOT NULL,
      EXAM_BODYS_NAME TEXT,
      created_at TEXT DEFAULT '2026-01-01'
    )`)
  }
  fs.writeFileSync(sqliteFile, Buffer.from(seed.export()))
  seed.close()

  const env = { ...process.env, DBSHELL_DATA: dataDir, PORT: String(PORT), DBSHELL_NO_OPEN: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  const server = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env,
    stdio: 'ignore',
    windowsHide: true,
  })

  try {
    await waitServer()
    const xlsxBuffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' })
    const uploaded = await upload('病理部位.xlsx', xlsxBuffer)
    check(uploaded.status === 200 && uploaded.json?.sheets?.length === 4, '上传 xlsx 成功并返回工作表列表')
    const uploadId = uploaded.json?.id
    check(typeof uploadId === 'string' && uploadId.length > 0, '上传返回 uploadId')
    check(Array.isArray(uploaded.json?.formats) && uploaded.json.formats.join(',') === 'sql', '上传返回的可用输出格式只有 SQL')
    check(!fs.existsSync(path.join(dataDir, 'convert-uploads')), '上传文件只在内存缓存，不往数据目录写副本')

    const preview = await api('/api/convert/preview', 'POST', {
      uploadId,
      sheet: 'Sheet1',
      headerRow: 'auto',
    })
    check(preview.status === 200 && preview.json?.totalRows === 100 && preview.json?.headerRow === 1, '预览接口返回 100 行，表头第 1 行')
    check(preview.json?.previewRows?.[0]?.[1] === '048', '预览接口保住前导零 048')

    const columns = preview.json.columns.map((column) => ({ index: column.index, type: 'auto' }))
    const created = await api('/api/connections', 'POST', {
      name: '转换测试',
      driver: 'sqlite',
      host: '',
      port: 0,
      user: '',
      password: '',
      database: '',
      file: sqliteFile,
    })
    check(created.status === 201 && Boolean(created.json?.connection?.id), '创建临时 SQLite 连接')
    const connectionId = created.json.connection.id
    const target = { connectionId, database: 'main', schema: 'main', table: 'exam_body_part' }
    const runPayload = {
      uploadId,
      sheet: 'Sheet1',
      headerRow: 'auto',
      columns,
      mapping: MAPPING,
      target,
      format: 'sql',
    }

    // 生成的 SQL 文本：SQLite 方言 + 目标表列，直接执行能写进去
    const sqlContent = await api('/api/convert/run', 'POST', { ...runPayload, delivery: 'content' })
    check(
      sqlContent.status === 200 &&
        String(sqlContent.json?.content || '').startsWith(
          'INSERT INTO "main"."exam_body_part" ("user_id", "EXAM_BODYS_CODE", "EXAM_BODYS_NAME") VALUES (7, \'048\', \'部位1\')',
        ),
      '文本接口按目标表生成 SQLite 语句（含固定值 7、跳过自增列）',
    )
    check(
      sqlContent.json?.table === 'exam_body_part' && sqlContent.json?.dialect === 'sqlite' && sqlContent.json?.schema === 'main',
      '文本接口返回目标表 / 方言 / 模式',
    )

    const executed = await api('/api/query', 'POST', {
      connectionId,
      database: 'main',
      sql: sqlContent.json.content,
      skipHistory: true,
    })
    check(executed.status === 200 && executed.json?.statements?.every((item) => item.status === 'ok'), '生成的 SQL 直接执行成功')
    await sleep(150)
    const verifySql = await api('/api/query', 'POST', {
      connectionId,
      database: 'main',
      sql: "SELECT COUNT(*), SUM(user_id), MIN(created_at), MIN(EXAM_BODYS_CODE), MIN(id) FROM exam_body_part",
      skipHistory: true,
    })
    const [count, userSum, createdAt, minCode, minId] = verifySql.json?.statements?.[0]?.rows?.[0] || []
    check(Number(count) === 100, '生成的 SQL 执行后目标表有 100 行')
    check(Number(userSum) === 700, '每行 user_id 都是固定值 7')
    check(createdAt === '2026-01-01', '省略的 created_at 用了数据库默认值')
    check(minCode === '002' && Number(minId) >= 1, '自增 id 由数据库生成，编码保留前导零')

    // 文件接口：.sql 字节
    const sqlFile = await fetch(`${BASE}/api/convert/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...runPayload, delivery: 'file' }),
    })
    const sqlBytes = Buffer.from(await sqlFile.arrayBuffer())
    check(sqlFile.status === 200 && sqlFile.headers.get('content-type')?.includes('application/sql'), '文件接口返回 SQL 类型')
    check(
      decodeURIComponent(String(sqlFile.headers.get('content-disposition') || '')).includes('病理部位_Sheet1.sql'),
      '文件接口给出默认文件名 .sql',
    )
    check(
      sqlBytes.toString('utf8').startsWith('INSERT INTO "main"."exam_body_part" ("user_id", "EXAM_BODYS_CODE", "EXAM_BODYS_NAME")'),
      '保存的 SQL 文件内容与文本接口一致',
    )

    // 直接导入用行：映射后的目标列名与值
    const rowsRes = await api('/api/convert/run', 'POST', {
      ...runPayload,
      target: { ...target, table: 'exam_body_part_rows' },
      delivery: 'rows',
    })
    check(
      rowsRes.status === 200 &&
        rowsRes.json?.rows?.length === 100 &&
        rowsRes.json?.columns?.join(',') === 'user_id,EXAM_BODYS_CODE,EXAM_BODYS_NAME' &&
        rowsRes.json?.rows?.[0]?.[0] === 7 &&
        rowsRes.json?.rows?.[0]?.[1] === '048',
      'rows 接口返回映射后的目标表列名与 100 行',
    )
    const imported = await api('/api/rows/insert-many', 'POST', {
      connectionId,
      database: 'main',
      schema: 'main',
      table: 'exam_body_part_rows',
      columns: rowsRes.json.columns,
      rows: rowsRes.json.rows,
    })
    check(imported.status === 200 && imported.json?.inserted === 100, '把映射后的 100 行直接导入已有表')
    await sleep(150)
    const verifyRows = await api('/api/query', 'POST', {
      connectionId,
      database: 'main',
      sql: "SELECT COUNT(*), SUM(user_id), MIN(created_at), MIN(EXAM_BODYS_CODE) FROM exam_body_part_rows",
      skipHistory: true,
    })
    const [rowCount, rowUserSum, rowCreatedAt, rowMinCode] = verifyRows.json?.statements?.[0]?.rows?.[0] || []
    check(Number(rowCount) === 100 && Number(rowUserSum) === 700, '直接导入的 100 行 user_id 也都是固定值 7')
    check(rowCreatedAt === '2026-01-01' && rowMinCode === '002', '直接导入时省略列用默认值、编码保留前导零')

    const after = await api('/api/rows/insert-many', 'POST', {
      connectionId,
      database: 'main',
      schema: 'main',
      table: 'exam_body_part_rows',
      columns: ['NO_SUCH_COLUMN'],
      rows: [['x']],
    })
    check(after.status === 400, '目标表不存在的列会明确报错')

    // xls 走接口
    const xlsBuffer = XLSX.write(workbook, { type: 'buffer', bookType: 'biff8' })
    const uploadedXls = await upload('病理部位.xls', xlsBuffer)
    check(uploadedXls.status === 200 && uploadedXls.json?.kind === 'excel', '上传 xls 成功')
    const previewXls = await api('/api/convert/preview', 'POST', {
      uploadId: uploadedXls.json.id,
      sheet: 'Sheet1',
      headerRow: 'auto',
    })
    check(previewXls.status === 200 && previewXls.json?.totalRows === 100 && previewXls.json?.previewRows?.[0]?.[1] === '048', 'xls 预览接口正常并保留前导零')

    // 错误路径
    const badExt = await upload('bad.txt', Buffer.from('a,b'))
    check(badExt.status === 400, '不支持的上传扩展名返回 400')
    const emptyUpload = await upload('empty.csv', Buffer.alloc(0))
    check(emptyUpload.status === 400, '空上传返回 400')
    const expired = await api('/api/convert/preview', 'POST', {
      uploadId: 'not-exists',
      sheet: 'Sheet1',
      headerRow: 'auto',
    })
    check(expired.status === 404, '不存在的 uploadId 返回 404')
    const missingTarget = await api('/api/convert/run', 'POST', { ...runPayload, target: undefined, delivery: 'content' })
    check(missingTarget.status === 400 && /目标连接/.test(missingTarget.json?.error?.message || ''), '缺少目标连接返回 400')
    const missingMapping = await api('/api/convert/run', 'POST', {
      ...runPayload,
      mapping: [{ target: 'EXAM_BODYS_CODE', mode: 'source', sourceIndex: 1 }],
      delivery: 'content',
    })
    check(
      missingMapping.status === 400 && /必填列.*user_id/.test(missingMapping.json?.error?.message || ''),
      '必填列没有提供值时接口返回 400 并指出列名',
    )
    const noTable = await api('/api/convert/run', 'POST', {
      ...runPayload,
      target: { ...target, table: 'no_such_table' },
      delivery: 'content',
    })
    check(noTable.status === 400, '目标表不存在返回 400')
    const badFormat = await api('/api/convert/run', 'POST', { ...runPayload, format: 'csv', delivery: 'content' })
    check(badFormat.status === 400, '请求 CSV 输出格式返回 400')
  } finally {
    try {
      server.kill()
    } catch {
      /* 已退出 */
    }
    await sleep(200)
    try {
      fs.rmSync(dataDir, { recursive: true, force: true })
    } catch {
      /* 文件仍被占用时留给系统清理 */
    }
  }
}

async function main() {
  const workbook = buildWorkbook()
  coreTests(workbook)
  await apiTests(workbook)
  console.log(failures.length ? `\n共 ${failures.length} 项失败` : '\n全部通过')
  if (failures.length) process.exitCode = 1
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
