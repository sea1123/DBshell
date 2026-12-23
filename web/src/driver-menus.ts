import type { IconName } from './components/Icon'
import type { DriverMeta } from './types'

/**
 * 侧栏右键菜单的驱动差异集中在这里（纯函数，不碰 DOM / React）。
 *
 * 规则：
 *   - 新建 / 删除数据库：只有 capability 里声明了 createDatabase / dropDatabase 的驱动才出现；
 *     MySQL 系（MySQL / MariaDB / TiDB）和 PostgreSQL 有实现；达梦、Oracle、SQL Server、SQLite 没有。
 *   - 用户管理：只有声明了 users 的驱动才出现（TiDB、SQLite 不出现）。
 *   - 文案跟着 meta.databaseNoun 走：Oracle / 达梦称「模式」，其余称「数据库」。
 */

export type ConnectionMenuAction =
  | 'createDatabase'
  | 'users'
  | 'refreshDatabases'
  | 'editConnection'
  | 'testConnection'
  | 'deleteConnection'

export type DatabaseMenuAction =
  | 'refresh'
  | 'createTable'
  | 'createDatabase'
  | 'exportDatabase'
  | 'importDatabase'
  | 'copyName'
  | 'dropDatabase'

interface MenuEntryBase {
  label: string
  icon: IconName
  disabled?: boolean
  danger?: boolean
}

export type ConnectionMenuItem =
  | { kind: 'separator' }
  | ({ kind: 'action'; action: ConnectionMenuAction } & MenuEntryBase)

export type DatabaseMenuItem =
  | { kind: 'separator' }
  | ({ kind: 'action'; action: DatabaseMenuAction } & MenuEntryBase)

export interface DriverMenuContext {
  /** 当前连接的驱动 meta（还没加载到时为 undefined / null，按默认称呼和未声明能力处理） */
  meta?: DriverMeta | null
  /** 当前连接的能力判断（调用方已绑定具体连接） */
  can: (capability: string) => boolean
}

export function databaseNoun(meta?: DriverMeta | null): string {
  return meta?.databaseNoun?.trim() || '数据库'
}

/** 默认称呼保留原来的短文案，避免 MySQL / PostgreSQL 等菜单文案无谓变化 */
function refreshDatabasesLabel(noun: string) {
  return noun === '数据库' ? '刷新库列表' : `刷新${noun}列表`
}

function copyDatabaseLabel(noun: string) {
  return noun === '数据库' ? '复制库名' : `复制${noun}名`
}

export function buildConnectionMenu({ meta, can }: DriverMenuContext): ConnectionMenuItem[] {
  const noun = databaseNoun(meta)
  const items: ConnectionMenuItem[] = []
  if (can('createDatabase')) {
    items.push({
      kind: 'action',
      action: 'createDatabase',
      label: `新建${noun}…`,
      icon: 'plus',
      disabled: !can('ddl'),
    })
  }
  if (can('users')) {
    items.push({ kind: 'action', action: 'users', label: '用户管理…', icon: 'eye' })
  }
  items.push({
    kind: 'action',
    action: 'refreshDatabases',
    label: refreshDatabasesLabel(noun),
    icon: 'refresh',
  })
  items.push({ kind: 'separator' })
  items.push({ kind: 'action', action: 'editConnection', label: '编辑连接', icon: 'edit' })
  items.push({ kind: 'action', action: 'testConnection', label: '测试连接', icon: 'plug' })
  items.push({ kind: 'separator' })
  items.push({ kind: 'action', action: 'deleteConnection', label: '删除连接', icon: 'trash', danger: true })
  return items
}

export function buildDatabaseMenu({ meta, can }: DriverMenuContext): DatabaseMenuItem[] {
  const noun = databaseNoun(meta)
  const items: DatabaseMenuItem[] = [
    { kind: 'action', action: 'refresh', label: '刷新', icon: 'refresh' },
    { kind: 'action', action: 'createTable', label: '新建表…', icon: 'plus', disabled: !can('ddl') },
  ]
  if (can('createDatabase')) {
    items.push({
      kind: 'action',
      action: 'createDatabase',
      label: `新建${noun}…`,
      icon: 'plus',
      disabled: !can('ddl'),
    })
  }
  items.push({ kind: 'separator' })
  items.push({
    kind: 'action',
    action: 'exportDatabase',
    label: '导出为 SQL 脚本…',
    icon: 'download',
    disabled: !can('export'),
  })
  items.push({ kind: 'action', action: 'importDatabase', label: '导入 SQL 脚本…', icon: 'upload' })
  items.push({ kind: 'separator' })
  items.push({ kind: 'action', action: 'copyName', label: copyDatabaseLabel(noun), icon: 'copy' })
  if (can('dropDatabase')) {
    items.push({
      kind: 'action',
      action: 'dropDatabase',
      label: `删除${noun}…`,
      icon: 'trash',
      danger: true,
      disabled: !can('ddl'),
    })
  }
  return items
}
