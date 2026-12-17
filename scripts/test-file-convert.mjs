/**
 * 导入文件转换核心 / 接口测试（不依赖浏览器、不碰真实数据库）：
 *   1. xlsx / xls 解析、工作表识别、表头自动识别、前导零 / 日期 / 引号 / 换行；
 *   2. SQL（多种方言）/ CSV / JSON / XLSX 输出与列类型覆盖；
 *   3. 上传 / 预览 / 生成 / 结果校验接口；
 *   4. 直接导入：规范化行 + /api/rows/insert-many 写入临时 SQLite 已有表。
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

function sheet1Columns(preview) {
  return preview.columns.map((column) => ({
    index: column.index,
    name: column.name,
    type: 'auto',
    include: column.hasHeader,
  }))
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
    () => runConversion(uploadXlsx, { sheet: 'Sheet2', headerRow: 'auto', columns: [], format: 'csv' }),
    /没有数据行|缺少列配置|至少选择一列/,
    '空工作表/无列配置转换被拒绝',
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
  const csvJson = JSON.parse(
    runConversion(csvUpload, {
      sheet: 'Sheet1',
      headerRow: 'auto',
      columns: csvPreview.columns.map((column) => ({
        index: column.index,
        name: column.name,
        type: 'auto',
        include: true,
      })),
      format: 'json',
    }).content,
  )
  check(csvJson[0].编码 === '048' && csvJson[0].序号 === 1, 'CSV → JSON：数字为数字，编码为字符串')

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
  const jsonOut = runConversion(jsonUpload, {
    sheet: 'Sheet1',
    headerRow: 'auto',
    columns: jsonPreview.columns.map((column) => ({
      index: column.index,
      name: column.name,
      type: 'auto',
      include: true,
    })),
    format: 'json',
  }).content
  check(JSON.parse(jsonOut)[1].QTY === 1, 'JSON → JSON：数据可往返')

  /* ---- 转换 ---- */
  const columns1 = sheet1Columns(preview1)
  const sqlMysql = runConversion(uploadXlsx, {
    sheet: 'Sheet1',
    headerRow: 'auto',
    columns: columns1,
    format: 'sql',
    table: 'exam_body_part',
    dialect: 'mysql',
  })
  check(sqlMysql.content.startsWith('INSERT INTO `exam_body_part` (`EXAM_BODYS_CODE`, `EXAM_BODYS_NAME`) VALUES '), 'MySQL：表名与列名用反引号')
  check(sqlMysql.content.includes("('048', '部位1')") && sqlMysql.content.includes("('100', '部位100')"), 'SQL：保留编码前导零，包含首尾行')
  check((sqlMysql.content.match(/INSERT INTO/g) || []).length === 1, 'MySQL：100 行合并为一条多行 INSERT')
  check(sqlMysql.content.trimEnd().endsWith(';'), 'SQL 以分号结束')

  const sqlPg = runConversion(uploadXlsx, {
    sheet: 'Sheet1',
    headerRow: 'auto',
    columns: columns1,
    format: 'sql',
    table: 'exam_body_part',
    dialect: 'postgres',
  })
  check(sqlPg.content.startsWith('INSERT INTO "exam_body_part" ("EXAM_BODYS_CODE", "EXAM_BODYS_NAME") VALUES '), 'PostgreSQL：双引号标识符')

  const sqlMssql = runConversion(uploadXlsx, {
    sheet: 'Sheet1',
    headerRow: 'auto',
    columns: columns1,
    format: 'sql',
    table: 'exam_body_part',
    dialect: 'mssql',
  })
  check(sqlMssql.content.startsWith('INSERT INTO [exam_body_part] ([EXAM_BODYS_CODE], [EXAM_BODYS_NAME]) VALUES '), 'SQL Server：方括号标识符')

  const sqlOracle = runConversion(uploadXlsx, {
    sheet: 'Sheet1',
    headerRow: 'auto',
    columns: columns1,
    format: 'sql',
    table: 'exam_body_part',
    dialect: 'oracle',
  })
  check((sqlOracle.content.match(/INSERT INTO/g) || []).length === 100, 'Oracle：逐行 INSERT（100 条）')
  check(sqlOracle.content.includes('\nINSERT INTO "exam_body_part"') && sqlOracle.content.endsWith(';\n'), 'Oracle：每条语句独立结束')

  const csv = runConversion(uploadXlsx, {
    sheet: 'Sheet1',
    headerRow: 'auto',
    columns: columns1,
    format: 'csv',
  })
  check(csv.content.charCodeAt(0) === 0xfeff, 'CSV：以 UTF-8 BOM 开头')
  check(
    csv.content.startsWith('\uFEFFEXAM_BODYS_CODE,EXAM_BODYS_NAME\r\n048,部位1\r\n'),
    'CSV：表头与首行正确',
  )

  const json = JSON.parse(
    runConversion(uploadXlsx, { sheet: 'Sheet1', headerRow: 'auto', columns: columns1, format: 'json' }).content,
  )
  check(Array.isArray(json) && json.length === 100, 'JSON：100 条对象数组')
  check(json[0].EXAM_BODYS_CODE === '048' && json[99].EXAM_BODYS_NAME === '部位100', 'JSON：字段与值正确')

  const xlsxOut = runConversion(uploadXlsx, { sheet: 'Sheet1', headerRow: 'auto', columns: columns1, format: 'xlsx' })
  const outBook = XLSX.read(xlsxOut.buffer, { type: 'buffer' })
  const outRows = XLSX.utils.sheet_to_json(outBook.Sheets[outBook.SheetNames[0]], { header: 1, raw: false })
  check(outRows.length === 101 && outRows[0][0] === 'EXAM_BODYS_CODE' && outRows[1][0] === '048', 'XLSX：表头 + 100 行数据可被重新读取')

  const rows = convertRowsForImport(uploadXlsx, {
    sheet: 'Sheet1',
    headerRow: 'auto',
    columns: columns1,
  })
  check(rows.columns.join(',') === 'EXAM_BODYS_CODE,EXAM_BODYS_NAME' && rows.rows.length === 100 && rows.rows[0][0] === '048', '直接导入用行：列名和值正确')

  const previewMixedCols = previewMixed.columns.map((column) => ({
    index: column.index,
    name: column.name,
    type: 'auto',
    include: true,
  }))
  const mixedJson = JSON.parse(
    runConversion(uploadXlsx, { sheet: '类型混合', headerRow: 'auto', columns: previewMixedCols, format: 'json' }).content,
  )
  check(mixedJson[0].数量 === 12 && mixedJson[0].日期 === '2024-01-02' && mixedJson[0].编码 === '00123', 'JSON：数字保持数字、日期格式化、编码保持文本')
  check(mixedJson[1].备注 === "O'Brien" && mixedJson[2].备注 === 'line1\nline2', 'JSON：引号与换行原样保留')
  const mixedSql = runConversion(uploadXlsx, {
    sheet: '类型混合',
    headerRow: 'auto',
    columns: previewMixedCols,
    format: 'sql',
    table: 't_mixed',
    dialect: 'mysql',
  })
  check(mixedSql.content.includes("'O''Brien'") && /'line1\nline2'/.test(mixedSql.content), 'SQL：单引号转义，换行保留在字符串里')
  const mixedCsv = runConversion(uploadXlsx, {
    sheet: '类型混合',
    headerRow: 'auto',
    columns: previewMixedCols,
    format: 'csv',
  })
  check(mixedCsv.content.includes('"含,逗号"') && mixedCsv.content.includes('"line1\nline2"') && mixedCsv.content.includes('"含""引号"""'), 'CSV：逗号、换行、双引号正确加引号')

  const quantityAsText = previewMixedCols.map((column) =>
    previewMixed.columns[column.index].name === '数量' ? { ...column, type: 'text' } : column,
  )
  const textJson = JSON.parse(
    runConversion(uploadXlsx, { sheet: '类型混合', headerRow: 'auto', columns: quantityAsText, format: 'json' }).content,
  )
  check(textJson[0].数量 === '12', '列类型改为文本后，数字输出字符串')

  expectConvertError(
    () => runConversion(uploadXlsx, { sheet: 'Sheet1', headerRow: 'auto', columns: columns1, format: 'sql', table: '' }),
    /表名/,
    'SQL 缺少表名被拒绝',
  )
  expectConvertError(
    () => runConversion(uploadXlsx, { sheet: 'Sheet1', headerRow: 'auto', columns: columns1, format: 'xml' }),
    /不支持的输出格式/,
    '不支持的输出格式被拒绝',
  )
  expectConvertError(
    () =>
      runConversion(uploadXlsx, {
        sheet: 'Sheet1',
        headerRow: 'auto',
        columns: columns1.map((column) => ({ ...column, name: '重复列' })),
        format: 'csv',
      }),
    /列名不能重复/,
    '重复列名被拒绝',
  )
  expectConvertError(
    () =>
      runConversion(uploadXlsx, {
        sheet: 'Sheet1',
        headerRow: 'auto',
        columns: columns1.map((column) => ({ ...column, include: false })),
        format: 'csv',
      }),
    /至少选择一列/,
    '一列都不选被拒绝',
  )
  expectConvertError(
    () =>
      runConversion(uploadXlsx, {
        sheet: 'Sheet1',
        headerRow: 'auto',
        columns: columns1.map((column) => ({ ...column, name: ' ' })),
        format: 'csv',
      }),
    /列名不能为空/,
    '空列名被拒绝',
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
  seed.run('CREATE TABLE exam_body_part (EXAM_BODYS_CODE TEXT, EXAM_BODYS_NAME TEXT)')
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
    check(!fs.existsSync(path.join(dataDir, 'convert-uploads')), '上传文件只在内存缓存，不往数据目录写副本')

    const preview = await api('/api/convert/preview', 'POST', {
      uploadId,
      sheet: 'Sheet1',
      headerRow: 'auto',
    })
    check(preview.status === 200 && preview.json?.totalRows === 100 && preview.json?.headerRow === 1, '预览接口返回 100 行，表头第 1 行')
    check(preview.json?.previewRows?.[0]?.[1] === '048', '预览接口保住前导零 048')

    const columns = preview.json.columns.map((column) => ({
      index: column.index,
      name: column.name,
      type: 'auto',
      include: column.hasHeader,
    }))
    const sqlContent = await api('/api/convert/run', 'POST', {
      uploadId,
      sheet: 'Sheet1',
      headerRow: 'auto',
      columns,
      format: 'sql',
      table: 'exam_body_part',
      dialect: 'mysql',
      delivery: 'content',
    })
    check(sqlContent.status === 200 && sqlContent.json?.content?.includes("('048', '部位1')"), 'SQL 文本接口返回可复制语句')

    const csvFile = await fetch(`${BASE}/api/convert/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        uploadId,
        sheet: 'Sheet1',
        headerRow: 'auto',
        columns,
        format: 'csv',
        delivery: 'file',
      }),
    })
    const csvBytes = Buffer.from(await csvFile.arrayBuffer())
    check(csvFile.status === 200 && csvFile.headers.get('content-type')?.includes('text/csv'), '文件接口返回 CSV 类型')
    check(csvBytes[0] === 0xef && csvBytes[1] === 0xbb && csvBytes[2] === 0xbf, '文件接口的 CSV 带 UTF-8 BOM')
    check(decodeURIComponent(String(csvFile.headers.get('content-disposition') || '')).includes('病理部位_Sheet1.csv'), '文件接口给出默认文件名')

    const rowsRes = await api('/api/convert/run', 'POST', {
      uploadId,
      sheet: 'Sheet1',
      headerRow: 'auto',
      columns,
      format: 'json',
      delivery: 'rows',
    })
    check(rowsRes.status === 200 && rowsRes.json?.rows?.length === 100 && rowsRes.json?.columns?.join(',') === 'EXAM_BODYS_CODE,EXAM_BODYS_NAME', 'rows 接口返回规范化列名与 100 行')

    // 直接导入到已有表：临时 SQLite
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
    const imported = await api('/api/rows/insert-many', 'POST', {
      connectionId,
      database: 'main',
      schema: 'main',
      table: 'exam_body_part',
      columns: rowsRes.json.columns,
      rows: rowsRes.json.rows,
    })
    check(imported.status === 200 && imported.json?.inserted === 100, '把转换后的 100 行导入已有表')

    const after = await api('/api/rows/insert-many', 'POST', {
      connectionId,
      database: 'main',
      schema: 'main',
      table: 'exam_body_part',
      columns: ['NO_SUCH_COLUMN'],
      rows: [['x']],
    })
    check(after.status === 400, '目标表不存在的列会明确报错')

    // 用 sql.js 读落盘文件核实数据真的写进去了
    await sleep(100)
    const verify = new SQL.Database(fs.readFileSync(sqliteFile))
    const result = verify.exec(
      "SELECT COUNT(*), MIN(EXAM_BODYS_CODE), MAX(EXAM_BODYS_NAME) FROM exam_body_part",
    )
    verify.close()
    const [count, minCode, maxName] = result[0].values[0]
    check(count === 100 && minCode === '002' && maxName === '部位99', '临时 SQLite 里确实有 100 行且保留前导零')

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
    const missingTable = await api('/api/convert/run', 'POST', {
      uploadId,
      sheet: 'Sheet1',
      headerRow: 'auto',
      columns,
      format: 'sql',
      table: '',
      delivery: 'content',
    })
    check(missingTable.status === 400, 'SQL 运行缺少表名返回 400')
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
