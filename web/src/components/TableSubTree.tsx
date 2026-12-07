import { useEffect, useState } from 'react'
import type { Connection, TableChildren } from '../types'
import { api } from '../api'
import { Icon } from './Icon'

interface Props {
  conn: Connection
  database: string
  schema: string
  table: string
  /** 这一层的左缩进 */
  indent: number
  /** 当前已展开的节点（key → 是否展开） */
  expanded: Record<string, boolean>
  /** 变化时重新拉取（右键「刷新表」后要让结构跟着更新） */
  refreshKey?: number
  /** 双击索引时打开索引设计器 */
  onOpenIndex?: (table: string, indexName: string) => void
  toggle: (key: string) => void
}

/** 分组：key 用于展开状态，title 是显示名，icon 是图标 */
const GROUPS = [
  { key: 'columns', title: '列', icon: 'columns' },
  { key: 'indexes', title: '索引', icon: 'schema' },
  { key: 'constraints', title: '约束', icon: 'lock' },
  { key: 'foreignKeys', title: '外键', icon: 'plug' },
  { key: 'referencedBy', title: '引用', icon: 'external' },
  { key: 'triggers', title: '触发器', icon: 'trigger' },
] as const

/**
 * 表节点展开后显示的分组子树：列 / 索引 / 约束 / 外键 / 引用 / 触发器。
 * 默认全部收起，点哪组展开哪组；数据一次性取回，展开不再发请求。
 */
export function TableSubTree({
  conn,
  database,
  schema,
  table,
  indent,
  expanded,
  toggle,
  refreshKey = 0,
  onOpenIndex,
}: Props) {
  const [children, setChildren] = useState<TableChildren | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    api
      .tableChildren(conn.id, database, schema, table)
      .then((result) => {
        if (!cancelled) setChildren(result)
      })
      .catch((err) => {
        if (!cancelled) setError((err as Error).message)
      })
    return () => {
      cancelled = true
    }
  }, [conn.id, database, schema, table, refreshKey])

  if (error) {
    return (
      <div className="tree-empty" style={{ paddingLeft: indent }}>
        读取失败：{error}
      </div>
    )
  }
  if (!children) {
    return (
      <div className="tree-empty" style={{ paddingLeft: indent }}>
        正在读取结构…
      </div>
    )
  }

  const counts: Record<string, number> = {
    columns: children.columns?.length ?? 0,
    indexes: children.indexes?.length ?? 0,
    constraints: children.constraints?.length ?? 0,
    foreignKeys: children.foreignKeys?.length ?? 0,
    referencedBy: children.referencedBy?.length ?? 0,
    triggers: children.triggers?.length ?? 0,
  }

  const rows: React.ReactNode[] = []

  for (const group of GROUPS) {
    const groupKey = `grp:${conn.id}::${database}::${schema}::${table}::${group.key}`
    const open = Boolean(expanded[groupKey])
    const count = counts[group.key]

    rows.push(
      <div
        className="tree-row sub-group"
        key={groupKey}
        style={{ paddingLeft: indent }}
        data-node="table-group"
        data-group={group.key}
        data-empty={count === 0 ? '1' : '0'}
        data-table={table}
        onClick={() => toggle(groupKey)}
        title={`${group.title}（${count}）`}
      >
        <span className={`caret ${open ? 'open' : ''}`}>
          <Icon name={open ? 'chevron-down' : 'chevron-right'} size={11} />
        </span>
        <Icon name={group.icon as never} size={12} className="tree-icon" />
        <span className="tree-label">{group.title}</span>
        <span className="tree-count">{count}</span>
      </div>,
    )

    if (!open) continue

    const itemIndent = indent + 14
    const none = (
      <div className="tree-empty sub-empty" key={`${groupKey}-none`} style={{ paddingLeft: itemIndent }}>
        无
      </div>
    )

    if (group.key === 'columns') {
      rows.push(
        ...(count
          ? children.columns.map((column) => (
              <div
                className="tree-row sub-item"
                key={`${groupKey}-${column.name}`}
                style={{ paddingLeft: itemIndent }}
                data-node="column"
                data-of="columns"
                data-name={column.name}
                title={[
                  column.name,
                  column.type,
                  column.nullable ? '可空' : '非空',
                  column.default != null ? `默认 ${column.default}` : null,
                  column.comment || null,
                ].filter(Boolean).join('\n')}
              >
                <Icon name="columns" size={12} className="tree-icon" />
                <span className="tree-label">{column.name}</span>
                {column.key === 'PRI' ? <span className="tree-badge pk">PK</span> : null}
                {column.key === 'UNI' ? <span className="tree-badge pk">UQ</span> : null}
                {column.key === 'MUL' ? <span className="tree-badge pk">IX</span> : null}
                {column.comment ? <span className="tree-comment">{column.comment}</span> : null}
                <span className="tree-meta">{column.type}</span>
              </div>
            ))
          : [none]),
      )
      continue
    }

    if (group.key === 'indexes') {
      rows.push(
        ...(count
          ? children.indexes.map((index) => (
              <div
                className="tree-row sub-item"
                key={`${groupKey}-${index.name}`}
                style={{ paddingLeft: itemIndent }}
                data-node="tree-index"
                data-of="indexes"
                data-name={index.name}
                onDoubleClick={() => onOpenIndex?.(table, index.name)}
                title={`${index.name}\n列：${index.columns.join(', ')}${index.unique ? '\n唯一索引' : ''}`}
              >
                <Icon name="schema" size={12} className="tree-icon" />
                <span className="tree-label">{index.name}</span>
                {index.unique ? <span className="tree-badge pk">UQ</span> : null}
                <span className="tree-meta">{index.columns.join(', ')}</span>
              </div>
            ))
          : [none]),
      )
      continue
    }

    if (group.key === 'constraints') {
      rows.push(
        ...(count
          ? children.constraints.map((constraint) => (
              <div
                className="tree-row sub-item"
                key={`${groupKey}-${constraint.name}`}
                style={{ paddingLeft: itemIndent }}
                data-node="tree-constraint"
                data-of="constraints"
                data-name={constraint.name}
                title={`${constraint.type}：${constraint.columns.join(', ')}`}
              >
                <Icon name="lock" size={12} className="tree-icon" />
                <span className="tree-label">{constraint.name}</span>
                <span className="tree-meta">{constraint.type}</span>
              </div>
            ))
          : [none]),
      )
      continue
    }

    if (group.key === 'foreignKeys') {
      rows.push(
        ...(count
          ? children.foreignKeys.map((fk) => (
              <div
                className="tree-row sub-item"
                key={`${groupKey}-${fk.name}`}
                style={{ paddingLeft: itemIndent }}
                data-node="tree-fk"
                data-of="foreignKeys"
                data-name={fk.name}
                title={`${fk.name}\n${fk.columns.join(', ')} → ${fk.referencedTable}(${fk.referencedColumns.join(', ')})`}
              >
                <Icon name="plug" size={12} className="tree-icon" />
                <span className="tree-label">{fk.name}</span>
                <span className="tree-meta">
                  → {fk.referencedTable}
                </span>
              </div>
            ))
          : [none]),
      )
      continue
    }

    if (group.key === 'referencedBy') {
      rows.push(
        ...(count
          ? (children.referencedBy ?? []).map((ref) => (
              <div
                className="tree-row sub-item"
                key={`${groupKey}-${ref.table}-${ref.name}`}
                style={{ paddingLeft: itemIndent }}
                data-node="tree-referenced"
                data-of="referencedBy"
                data-name={ref.table}
                title={`${ref.table}.${ref.name} 引用了本表（${ref.columns.join(', ')}）`}
              >
                <Icon name="external" size={12} className="tree-icon" />
                <span className="tree-label">{ref.table}</span>
                <span className="tree-meta">{ref.name}</span>
              </div>
            ))
          : [none]),
      )
      continue
    }

    if (group.key === 'triggers') {
      rows.push(
        ...(count
          ? children.triggers.map((trigger) => (
              <div
                className="tree-row sub-item"
                key={`${groupKey}-${trigger.name}`}
                style={{ paddingLeft: itemIndent }}
                data-node="tree-trigger"
                data-of="triggers"
                data-name={trigger.name}
                title={`${trigger.name}\n${trigger.timing} ${trigger.event}`}
              >
                <Icon name="trigger" size={12} className="tree-icon" />
                <span className="tree-label">{trigger.name}</span>
                <span className="tree-meta">
                  {trigger.timing} {trigger.event}
                </span>
              </div>
            ))
          : [none]),
      )
    }
  }

  return <>{rows}</>
}