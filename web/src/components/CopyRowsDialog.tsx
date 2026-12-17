import { useEffect, useMemo, useState } from 'react'
import type { ColumnInfo, TableInfo } from '../types'
import { api, ApiError } from '../api'
import { Modal } from './Modal'
import { Icon } from './Icon'
import { useToast } from './Toast'

interface Props {
  connectionId: string
  database: string
  /** 来源描述（表名 / 查询标签），显示在副标题里 */
  sourceLabel?: string
  /** 结果列名 */
  columns: string[]
  /** 结果列对应的基表列名（可编辑结果才有）；不传就用 columns */
  sourceColumns?: string[]
  /** 要复制的行，值的顺序与 columns 一一对应 */
  rows: unknown[][]
  onClose: () => void
  onDone?: (target: { database: string; schema: string; table: string; inserted: number }) => void
}

/** 目标表里能匹配上的列：target 是目标表列名，valueIndex 指向来源行里的下标 */
interface ColumnPair {
  column: string
  valueIndex: number
}

function tableLabel(table: TableInfo, database: string) {
  return table.schema && table.schema !== database ? `${table.schema}.${table.name}` : table.name
}

export function CopyRowsDialog({
  connectionId,
  database,
  sourceLabel,
  columns,
  sourceColumns,
  rows,
  onClose,
  onDone,
}: Props) {
  const toast = useToast()
  /** 目标表所在的库：默认当前库，也可以选同一个连接里的其它库 */
  const [targetDatabase, setTargetDatabase] = useState(database)
  const [databases, setDatabases] = useState<string[]>(() => (database ? [database] : []))
  const [databasesError, setDatabasesError] = useState<string | null>(null)
  const [tables, setTables] = useState<TableInfo[] | null>(null)
  const [tablesError, setTablesError] = useState<string | null>(null)
  const [reloadSeq, setReloadSeq] = useState(0)
  const [keyword, setKeyword] = useState('')
  const [selected, setSelected] = useState<TableInfo | null>(null)
  const [targetColumns, setTargetColumns] = useState<ColumnInfo[] | null>(null)
  const [columnsLoading, setColumnsLoading] = useState(false)
  const [columnsError, setColumnsError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // 同一个连接里的库都可以当目标库
  useEffect(() => {
    let cancelled = false
    setDatabasesError(null)
    api
      .listDatabases(connectionId)
      .then((result) => {
        if (cancelled) return
        const names = result.databases.map((item) => item.name).filter(Boolean)
        if (database && !names.includes(database)) names.unshift(database)
        setDatabases(names.length ? names : database ? [database] : [])
      })
      .catch((err) => {
        if (cancelled) return
        // 读不到库列表时至少保留当前库，不让弹窗整个不可用
        setDatabases(database ? [database] : [])
        setDatabasesError((err as ApiError).message)
      })
    return () => {
      cancelled = true
    }
  }, [connectionId, database])

  // 目标库下的表（视图不能当写入目标）
  useEffect(() => {
    let cancelled = false
    setTables(null)
    setTablesError(null)
    if (!targetDatabase) {
      setTables([])
      return () => {
        cancelled = true
      }
    }
    api
      .listTables(connectionId, targetDatabase)
      .then((result) => {
        if (cancelled) return
        const list = result.tables
          .filter((table) => table.type === 'table')
          .slice()
          .sort((a, b) => a.schema.localeCompare(b.schema) || a.name.localeCompare(b.name))
        setTables(list)
      })
      .catch((err) => {
        if (cancelled) return
        setTables([])
        setTablesError((err as ApiError).message)
      })
    return () => {
      cancelled = true
    }
  }, [connectionId, targetDatabase, reloadSeq])

  // 选中的目标表：读它的列，按列名和来源列匹配
  useEffect(() => {
    if (!selected) {
      setTargetColumns(null)
      setColumnsError(null)
      return
    }
    let cancelled = false
    setTargetColumns(null)
    setColumnsError(null)
    setColumnsLoading(true)
    api
      .listColumns(connectionId, targetDatabase, selected.schema, selected.name)
      .then((result) => {
        if (!cancelled) setTargetColumns(result.columns)
      })
      .catch((err) => {
        if (!cancelled) setColumnsError((err as ApiError).message)
      })
      .finally(() => {
        if (!cancelled) setColumnsLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [connectionId, targetDatabase, selected])

  const sourceNames = useMemo(
    () => columns.map((name, index) => sourceColumns?.[index] || name),
    [columns, sourceColumns],
  )

  const mapping = useMemo<ColumnPair[]>(() => {
    if (!targetColumns) return []
    const used = new Set<number>()
    const pairs: ColumnPair[] = []
    for (const target of targetColumns) {
      const lower = target.name.toLowerCase()
      let index = sourceNames.findIndex((name, i) => !used.has(i) && name === target.name)
      if (index < 0) index = sourceNames.findIndex((name, i) => !used.has(i) && name.toLowerCase() === lower)
      if (index < 0) continue
      used.add(index)
      pairs.push({ column: target.name, valueIndex: index })
    }
    return pairs
  }, [sourceNames, targetColumns])

  const ignored = useMemo(
    () => sourceNames.filter((_, index) => !mapping.some((pair) => pair.valueIndex === index)),
    [mapping, sourceNames],
  )

  const visibleTables = useMemo(() => {
    const list = tables ?? []
    const kw = keyword.trim().toLowerCase()
    if (!kw) return list
    return list.filter(
      (table) => table.name.toLowerCase().includes(kw) || table.schema.toLowerCase().includes(kw),
    )
  }, [tables, keyword])

  const submit = async () => {
    if (!selected || busy) return
    if (!mapping.length) {
      setError('目标表和来源没有同名的列，无法复制')
      return
    }
    setError(null)
    setBusy(true)
    try {
      const result = await api.insertManyRows({
        connectionId,
        database: targetDatabase,
        schema: selected.schema,
        table: selected.name,
        columns: mapping.map((pair) => pair.column),
        rows: rows.map((row) =>
          mapping.map((pair) => {
            const value = row[pair.valueIndex]
            return value === undefined ? null : value
          }),
        ),
      })
      const targetLabel =
        targetDatabase && targetDatabase !== database ? `${targetDatabase}.${selected.name}` : selected.name
      toast.ok(`已复制 ${result.inserted} 行到 ${targetLabel}`)
      onDone?.({
        database: targetDatabase,
        schema: selected.schema,
        table: selected.name,
        inserted: result.inserted,
      })
      onClose()
    } catch (err) {
      setError((err as ApiError).message)
    } finally {
      setBusy(false)
    }
  }

  const subtitle = [
    sourceLabel,
    database,
    rows.length ? `已选 ${rows.length} 行` : null,
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <Modal
      title="复制到表中"
      subtitle={subtitle}
      onClose={() => (busy ? undefined : onClose())}
      closeOnOverlay={!busy}
      width={560}
      footer={
        <>
          <div style={{ flex: 1 }} />
          <button className="btn sm" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button
            className="btn primary sm"
            onClick={() => void submit()}
            disabled={!selected || !mapping.length || busy}
            title={!selected ? '先在下面选一张目标表' : !mapping.length ? '没有同名的列可以写入' : ''}
            data-action="copy-confirm"
          >
            {busy ? <Icon name="spinner" size={13} className="spin" /> : <Icon name="table" size={13} />}
            复制 {rows.length} 行
          </button>
        </>
      }
    >
      <div className="copy-rows-summary">
        把选中的 <strong>{rows.length}</strong> 行按<strong>列名</strong>写入下面选中的表；
        目标表里有、来源里没有的列用默认值，来源里多出来的列会被忽略。
      </div>

      <div className="copy-target-database">
        <label htmlFor="copy-target-database">目标库</label>
        <select
          id="copy-target-database"
          className="input"
          value={targetDatabase}
          onChange={(event) => {
            setTargetDatabase(event.target.value)
            // 换库后旧表不再可选，清掉它和已经读出来的列
            setSelected(null)
            setTargetColumns(null)
            setColumnsError(null)
            setError(null)
          }}
          disabled={busy}
          title={databasesError ? `读取库列表失败，只能选当前库：${databasesError}` : '目标表所在的库（同一个连接内）'}
          data-action="copy-target-database"
        >
          {targetDatabase ? null : <option value="">（请选择目标库）</option>}
          {databases.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
        {databasesError ? (
          <span className="copy-target-database-warn" title={databasesError}>
            读取库列表失败，只能选当前库
          </span>
        ) : null}
      </div>

      <div className="copy-target-picker">
        <div className="copy-target-toolbar">
          <div className="copy-target-search">
            <Icon name="search" size={13} className="search-icon" />
            <input
              className="input"
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              placeholder="按表名筛选"
              autoFocus
              data-action="copy-target-search"
            />
          </div>
          <button
            className="btn sm"
            onClick={() => setReloadSeq((value) => value + 1)}
            disabled={tables === null || busy}
            title="重新读取这个库里的表"
          >
            <Icon name="refresh" size={13} />
            刷新
          </button>
        </div>

        <div className="copy-target-list" role="listbox" data-action="copy-target-list">
          {tables === null ? (
            <div className="tree-empty">正在读取表列表…</div>
          ) : tablesError ? (
            <div className="tree-error">读取失败：{tablesError}</div>
          ) : visibleTables.length === 0 ? (
            <div className="tree-empty">{keyword.trim() ? '没有匹配的表' : '这个库里没有可写入的表'}</div>
          ) : (
            visibleTables.map((table) => {
              const active =
                selected?.schema === table.schema && selected?.name === table.name
              return (
                <button
                  key={`${table.schema}.${table.name}`}
                  type="button"
                  role="option"
                  aria-selected={active}
                  className={`copy-target-row ${active ? 'active' : ''}`}
                  onClick={() => {
                    setSelected(table)
                    setError(null)
                  }}
                  data-action="copy-target"
                  data-name={table.name}
                >
                  <Icon name="table" size={13} />
                   <span className="copy-target-name">{tableLabel(table, targetDatabase)}</span>
                  {table.comment ? <span className="copy-target-comment">{table.comment}</span> : null}
                  {table.rows != null ? (
                    <span className="copy-target-meta">{table.rows.toLocaleString()} 行</span>
                  ) : null}
                </button>
              )
            })
          )}
        </div>
      </div>

      {selected ? (
        <div className="copy-map">
          {columnsLoading ? (
            <span className="dim">正在读取 {tableLabel(selected, targetDatabase)} 的字段…</span>
          ) : columnsError ? (
            <span style={{ color: 'var(--danger)' }}>读取目标表字段失败：{columnsError}</span>
          ) : targetColumns ? (
            mapping.length ? (
              <>
                <div>
                  将写入 <strong>{mapping.length}</strong> 列：
                  <span className="mono"> {mapping.map((pair) => pair.column).join(', ')}</span>
                </div>
                {ignored.length ? (
                  <div className="copy-map-warn">
                    忽略来源里目标表没有的列：
                    <span className="mono"> {ignored.join(', ')}</span>
                  </div>
                ) : null}
                {targetColumns.length > mapping.length ? (
                  <div className="dim">
                    目标表其余 {targetColumns.length - mapping.length} 列不提供值（用默认值 / NULL）
                  </div>
                ) : null}
              </>
            ) : (
              <span style={{ color: 'var(--danger)' }}>
                目标表和来源没有同名的列，无法复制（来源列：
                <span className="mono">{sourceNames.join(', ')}</span>）
              </span>
            )
          ) : null}
        </div>
      ) : null}

      {error ? (
        <div className="test-result err">
          <Icon name="warning" size={14} />
          <span>{error}</span>
        </div>
      ) : null}
    </Modal>
  )
}
