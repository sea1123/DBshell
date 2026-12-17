import { useCallback, useEffect, useState } from 'react'
import type { Connection, RollbackInfoResult } from '../types'
import { api } from '../api'
import { Icon } from '../components/Icon'
import { useToast } from '../components/Toast'
import { RollbackSection } from './RollbackSection'

interface Props {
  conn: Connection
  database: string
  onLoadSql: (sql: string, database?: string) => void
  /** 驱动能力：能否显示 binlog / 自动回滚页签 */
  canBinlog?: boolean
  canRollback?: boolean
  /** 能显示慢 SQL / 锁页签（SQLite 只有回滚） */
  canDiagnose?: boolean
}

type TabKey = 'slow' | 'locks' | 'binlog' | 'rollback'

const TABS: { key: TabKey; label: string; icon: 'warning' | 'lock' | 'external' | 'refresh' }[] = [
  { key: 'slow', label: '慢 SQL', icon: 'warning' },
  { key: 'locks', label: '锁与事务', icon: 'lock' },
  { key: 'binlog', label: 'binlog', icon: 'external' },
  { key: 'rollback', label: '自动回滚', icon: 'refresh' },
]

/** 诊断面板：慢查询、锁与长事务、binlog 浏览 */
export function DiagnosePanel({
  conn,
  database: incomingDatabase,
  onLoadSql,
  canBinlog = false,
  canRollback = false,
  canDiagnose = false,
}: Props) {
  // 工具标签可能没带库，退回连接自身的默认库
  const database = incomingDatabase || conn.database || ''
  const isMysql = ['mysql', 'mariadb', 'tidb'].includes(conn.driver)
  const showDiagnose = canDiagnose || isMysql
  const showRollback = canRollback || isMysql
  const showBinlog = canBinlog || isMysql
  const tabs = TABS.filter(
    (item) =>
      (item.key !== 'slow' || showDiagnose) &&
      (item.key !== 'locks' || showDiagnose) &&
      (item.key !== 'binlog' || showBinlog) &&
      (item.key !== 'rollback' || showRollback),
  )
  const toast = useToast()
  const [tab, setTab] = useState<TabKey>(showDiagnose ? 'slow' : 'rollback')
  const [loading, setLoading] = useState(false)

  const [slow, setSlow] = useState<Awaited<ReturnType<typeof api.slowQueries>> | null>(null)
  const [minSeconds, setMinSeconds] = useState(0)
  const [locks, setLocks] = useState<Awaited<ReturnType<typeof api.locks>> | null>(null)
  const [binlog, setBinlog] = useState<Awaited<ReturnType<typeof api.binlogInfo>> | null>(null)
  const [events, setEvents] = useState<Awaited<ReturnType<typeof api.binlogEvents>> | null>(null)
  const [activeFile, setActiveFile] = useState<string | null>(null)
  const [rollbackInfo, setRollbackInfo] = useState<RollbackInfoResult | null>(null)
  const [rollbackLoading, setRollbackLoading] = useState(false)
  /** 开关请求进行中 */
  const [switchBusy, setSwitchBusy] = useState(false)

  const loadSlow = useCallback(async () => {
    setLoading(true)
    try {
      setSlow(await api.slowQueries({ connectionId: conn.id, database: '', minSeconds, limit: 200 }))
    } catch (err) {
      toast.err((err as Error).message)
    } finally {
      setLoading(false)
    }
  }, [conn.id, minSeconds, toast])

  const loadLocks = useCallback(async () => {
    setLoading(true)
    try {
      setLocks(await api.locks({ connectionId: conn.id, database: '' }))
    } catch (err) {
      toast.err((err as Error).message)
    } finally {
      setLoading(false)
    }
  }, [conn.id, toast])

  const loadBinlog = useCallback(async () => {
    setLoading(true)
    try {
      setBinlog(await api.binlogInfo({ connectionId: conn.id, database }))
    } catch (err) {
      toast.err((err as Error).message)
    } finally {
      setLoading(false)
    }
  }, [conn.id, database, toast])

  const loadRollback = useCallback(async () => {
    setRollbackLoading(true)
    try {
      setRollbackInfo(await api.rollbackInfo({ connectionId: conn.id, database }))
    } catch (err) {
      toast.err((err as Error).message)
      setRollbackInfo(null)
    } finally {
      setRollbackLoading(false)
    }
  }, [conn.id, database, toast])

  useEffect(() => {
    // 慢 SQL / 锁按连接（不限定数据库）重新拉取
    if (showDiagnose) {
      void loadSlow()
      void loadLocks()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn.id])

  useEffect(() => {
    // binlog / 自动回滚按连接上下文库加载
    if (showBinlog) void loadBinlog()
    if (showRollback) void loadRollback()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn.id, database])

  // 当前页签被能力过滤掉时（例如 SQLite 只有自动回滚），自动切到第一个可用页签
  useEffect(() => {
    if (!tabs.some((item) => item.key === tab) && tabs.length) setTab(tabs[0].key)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn.id, canDiagnose, canRollback, canBinlog])

  /** 调运行时开关（慢查询日志 / log_output / long_query_time） */
  const toggleSwitch = async (
    name: string,
    enabled: boolean,
    value?: string | number,
    refresh?: () => void | Promise<void>,
  ) => {
    setSwitchBusy(true)
    try {
      const result = await api.diagnosticsSwitch({ connectionId: conn.id, database, name, enabled, value })
      if (result.ok === false) {
        toast.err(result.reason || '无法修改')
        if (result.hint) toast.ok(result.hint)
        return
      }
      toast.ok(result.sql ? '已执行：' + result.sql : '已修改')
      if (result.note) toast.ok(result.note)
      // 改完刷新对应页签的数据（锁页的操作不能刷慢 SQL）
      await (refresh ? refresh() : loadSlow())
    } catch (err) {
      toast.err((err as Error).message)
    } finally {
      setSwitchBusy(false)
    }
  }
  const openFile = async (file: string) => {
    setActiveFile(file)
    setLoading(true)
    try {
      setEvents(await api.binlogEvents({ connectionId: conn.id, database, file, limit: 300 }))
    } catch (err) {
      toast.err((err as Error).message)
    } finally {
      setLoading(false)
    }
  }

  const killSession = async (sessionId: number) => {
    try {
      await api.killSession({ connectionId: conn.id, database, sessionId })
      toast.ok(`已终止会话 ${sessionId}`)
      await loadLocks()
    } catch (err) {
      toast.err((err as Error).message)
    }
  }

  return (
    <div className="tool-panel">
      <div className="tool-tabs">
        {tabs.map((item) => (
          <button
            key={item.key}
            className={`tool-tab ${tab === item.key ? 'active' : ''}`}
            onClick={() => setTab(item.key)}
            data-diag-tab={item.key}
          >
            <Icon name={item.icon === 'lock' ? 'lock' : item.icon} size={12} />
            {item.label}
          </button>
        ))}
        <div className="tool-spacer" />
        <span className="tool-connection" data-tool-connection>
          当前连接：{conn.name}
        </span>
        <button
          className="btn sm"
          onClick={() => {
            if (tab === 'slow') void loadSlow()
            if (tab === 'locks') void loadLocks()
            if (tab === 'binlog') void loadBinlog()
            if (tab === 'rollback') void loadRollback()
          }}
          disabled={loading || rollbackLoading}
        >
          <Icon name="refresh" size={12} />
          刷新
        </button>
      </div>

      <div className="tool-body">
        {loading ? (
          <div className="placeholder">
            <Icon name="spinner" size={20} className="spin" />
            <div>正在读取…</div>
          </div>
        ) : null}

        {/* ---------- 慢 SQL ---------- */}
        {tab === 'slow' && !loading && slow ? (
          slow.available ? (
            <>
              <div className="tool-subbar">
                <span className="dim">
                  共 {slow.items?.length ?? 0} 条 · 来源 {slow.config?.source || 'mysql.slow_log'}
                </span>
                <span className="dim">
                  阈值 <input
                    className="input xs"
                    type="number"
                    min={0}
                    step={0.1}
                    value={minSeconds}
                    onChange={(event) => setMinSeconds(Number(event.target.value))}
                    onBlur={() => void loadSlow()}
                    style={{ width: 70, display: 'inline-block' }}
                  /> 秒
                </span>
                {isMysql ? (
                  <>
                    <span className="dim">
                      慢查询日志
                      <span className={`switch ${slow.config?.slowQueryLog === 'ON' ? 'on' : ''}`}>
                        <button
                          className="switch-btn"
                          disabled={switchBusy}
                          onClick={() => void toggleSwitch('slow_query_log', slow.config?.slowQueryLog !== 'ON')}
                          data-switch="slow_query_log"
                          title="运行时开关，不需要重启"
                        >
                          {slow.config?.slowQueryLog === 'ON' ? '已开启' : '已关闭'}
                        </button>
                      </span>
                    </span>
                    <button
                      className="btn sm"
                      disabled={switchBusy}
                      onClick={() => void toggleSwitch('log_output', true, 'FILE,TABLE')}
                      title="把日志同时写进 mysql.slow_log，界面才能查到"
                      data-switch-action="log_output"
                    >
                      写入表
                    </button>
                  </>
                ) : null}
              </div>
              {(slow.items?.length ?? 0) === 0 ? (
                <div className="placeholder">
                  <Icon name="check" size={22} />
                  <div className="big">没有慢查询</div>
                  <div>当前阈值下没有记录。可以把阈值调小，或等积累一些慢查询后再看</div>
                </div>
              ) : (
                <table className="tool-table">
                  <thead>
                    <tr>
                      <th style={{ width: 150 }}>开始时间</th>
                      <th style={{ width: 80 }}>耗时(s)</th>
                      <th style={{ width: 80 }}>锁等待(s)</th>
                      <th style={{ width: 80 }}>扫描行</th>
                      <th style={{ width: 80 }}>返回行</th>
                      <th style={{ width: 110 }}>数据库</th>
                      <th>SQL</th>
                      <th style={{ width: 66 }}>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {slow.items?.map((item, index) => (
                      <tr key={index}>
                        <td className="mono dim">{item.startTime || '-'}</td>
                        <td className="mono num-strong">{item.queryTime.toFixed(3)}</td>
                        <td className="mono dim">{item.lockTime.toFixed(3)}</td>
                        <td className="mono dim">{item.rowsExamined}</td>
                        <td className="mono dim">{item.rowsSent}</td>
                        <td className="mono dim">{item.database || '-'}</td>
                        <td className="sql-cell">
                          <div className="sql-clip" title={item.sql}>
                            {item.sql}
                          </div>
                        </td>
                        <td>
                          <button className="btn xs" onClick={() => onLoadSql(item.sql, item.database || database)}>
                            载入
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </>
          ) : (
            <div className="tool-empty">
              <Icon name="warning" size={24} />
              <div className="big">{slow.reason}</div>
              {slow.hint ? <div className="mono hint-block">{slow.hint}</div> : null}
              {slow.config?.slowQueryLogFile ? (
                <div className="dim">日志文件：{slow.config.slowQueryLogFile}</div>
              ) : null}
              {/* 能运行时开的直接给开关，省得用户自己去敲 SQL（仅 MySQL 系） */}
              {isMysql ? (
                <div className="switch-row">
                  <button
                    className="btn sm primary"
                    disabled={switchBusy}
                    onClick={async () => {
                      await toggleSwitch('slow_query_log', true)
                      await toggleSwitch('log_output', true, 'FILE,TABLE')
                      await loadSlow()
                    }}
                    data-switch-action="enable-slow-log"
                  >
                    一键开启慢查询日志
                  </button>
                  {slow.config?.logOutput ? (
                    <span className="dim">当前 log_output = {slow.config.logOutput}</span>
                  ) : null}
                </div>
              ) : null}
            </div>
          )
        ) : null}

        {/* ---------- 锁与事务 ---------- */}
        {tab === 'locks' && !loading && locks ? (
          locks.available ? (
            <>
              <div className="tool-subbar">
                <span className="dim">
                  长事务 {locks.summary?.transactions ?? 0} · 活动会话 {locks.summary?.sessions ?? 0} · 锁等待{' '}
                  {locks.summary?.waits ?? 0}
                </span>
                {(locks.notes ?? []).map((note, index) => (
                  <span key={index} className="diag-note">
                    {note}
                  </span>
                ))}
              </div>

              {/* 锁信息本身是只读的，不需要开关；这里放的是真正能运行时调整的 InnoDB 变量（仅 MySQL 系） */}
              {isMysql ? (
                <div className="tool-subbar toggle-bar">
                  <span className="dim">InnoDB 设置</span>
                  <span className="dim diag-toggle">
                    死锁写日志
                    <span className={`switch ${String(locks.toggles?.innodb_print_all_deadlocks).toUpperCase() === 'ON' ? 'on' : ''}`}>
                      <button
                        className="switch-btn"
                        disabled={switchBusy}
                        onClick={() =>
                          void toggleSwitch(
                            'innodb_print_all_deadlocks',
                            String(locks.toggles?.innodb_print_all_deadlocks).toUpperCase() !== 'ON',
                            undefined,
                            loadLocks,
                          )
                        }
                        data-switch="innodb_print_all_deadlocks"
                        title="开启后死锁会写进错误日志，方便排查"
                      >
                        {String(locks.toggles?.innodb_print_all_deadlocks).toUpperCase() === 'ON' ? '已开启' : '已关闭'}
                      </button>
                    </span>
                  </span>
                  <span className="dim diag-toggle">
                    锁等待超时
                    <input
                      className="input xs"
                      type="number"
                      min={1}
                      defaultValue={locks.toggles?.innodb_lock_wait_timeout ?? 50}
                      onBlur={(event) => {
                        const next = Number(event.target.value)
                        if (!Number.isFinite(next) || next < 1) return
                        void toggleSwitch('innodb_lock_wait_timeout', true, next, loadLocks)
                      }}
                      style={{ width: 68, display: 'inline-block' }}
                      data-switch-input="innodb_lock_wait_timeout"
                    /> 秒
                  </span>
                </div>
              ) : null}

              {(locks.waits?.length ?? 0) > 0 ? (
                <>
                  <div className="tool-section-title">锁等待（有会话被阻塞）</div>
                  <table className="tool-table">
                    <thead>
                      <tr>
                        <th style={{ width: 120 }}>等待事务</th>
                        <th style={{ width: 120 }}>阻塞事务</th>
                        <th style={{ width: 90 }}>会话</th>
                        <th style={{ width: 130 }}>表</th>
                        <th style={{ width: 120 }}>锁类型</th>
                        <th style={{ width: 120 }}>锁模式</th>
                      </tr>
                    </thead>
                    <tbody>
                      {locks.waits.map((wait, index) => (
                        <tr key={index}>
                          <td className="mono">{wait.waitingTrx}</td>
                          <td className="mono">{wait.blockingTrx}</td>
                          <td className="mono">{wait.threadId || '-'}</td>
                          <td className="mono">{wait.table || '-'}</td>
                          <td className="mono dim">{wait.lockType || '-'}</td>
                          <td className="mono dim">{wait.lockMode || '-'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </>
              ) : null}

              <div className="tool-section-title">长事务</div>
              <table className="tool-table">
                <thead>
                  <tr>
                    <th style={{ width: 100 }}>事务 ID</th>
                    <th style={{ width: 90 }}>状态</th>
                    <th style={{ width: 90 }}>持续(s)</th>
                    <th style={{ width: 90 }}>会话</th>
                    <th style={{ width: 90 }}>锁行数</th>
                    <th style={{ width: 90 }}>改行数</th>
                    <th>SQL</th>
                  </tr>
                </thead>
                <tbody>
                  {locks.transactions.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="dim center">
                        当前没有未提交的事务
                      </td>
                    </tr>
                  ) : (
                    locks.transactions.map((trx) => (
                      <tr key={trx.trxId}>
                        <td className="mono">{trx.trxId}</td>
                        <td className="dim">{trx.state}</td>
                        <td className={`mono ${trx.seconds > 60 ? 'num-alert' : ''}`}>{trx.seconds}</td>
                        <td className="mono">{trx.sessionId}</td>
                        <td className="mono dim">{trx.rowsLocked}</td>
                        <td className="mono dim">{trx.rowsModified}</td>
                        <td className="sql-cell">
                          <div className="sql-clip" title={trx.sql}>
                            {trx.sql || '(空闲事务)'}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>

              <div className="tool-section-title">活动会话</div>
              <table className="tool-table">
                <thead>
                  <tr>
                    <th style={{ width: 80 }}>会话</th>
                    <th style={{ width: 110 }}>用户</th>
                    <th style={{ width: 150 }}>来源</th>
                    <th style={{ width: 110 }}>数据库</th>
                    <th style={{ width: 90 }}>命令</th>
                    <th style={{ width: 80 }}>秒</th>
                    <th>SQL / 状态</th>
                    <th style={{ width: 80 }}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {locks.sessions.map((session) => (
                    <tr key={session.id}>
                      <td className="mono">{session.id}</td>
                      <td className="dim">{session.user}</td>
                      <td className="mono dim">{session.host}</td>
                      <td className="mono dim">{session.database || '-'}</td>
                      <td className="dim">{session.command}</td>
                      <td className={`mono ${session.seconds > 60 ? 'num-alert' : ''}`}>{session.seconds}</td>
                      <td className="sql-cell">
                        <div className="sql-clip" title={session.sql}>
                          {session.sql || session.state || '-'}
                        </div>
                      </td>
                      <td>
                        <button
                          className="btn xs danger"
                          onClick={() => {
                            if (window.confirm(`确定终止会话 ${session.id}？\n该会话上的语句会被中断，未提交的事务会回滚。`)) {
                              void killSession(session.id)
                            }
                          }}
                          data-kill-session={session.id}
                        >
                          终止
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          ) : (
            <div className="tool-empty">
              <Icon name="warning" size={24} />
              <div className="big">{locks.reason || '无法读取锁信息'}</div>
            </div>
          )
        ) : null}

        {/* ---------- binlog ---------- */}
        {tab === 'binlog' && !loading && binlog ? (
          binlog.available ? (
            <>
              <div className="tool-subbar">
                <span className="dim">
                  格式 {binlog.config?.format} · row_image {binlog.config?.rowImage} · 保留{' '}
                  {binlog.config?.expireSeconds}s · 共 {binlog.files?.length ?? 0} 个文件
                </span>
              </div>
              <div className="binlog-layout">
                <div className="binlog-files">
                  {binlog.files?.map((file) => (
                    <button
                      key={file.name}
                      className={`binlog-file ${activeFile === file.name ? 'active' : ''}`}
                      onClick={() => void openFile(file.name)}
                    >
                      <span className="mono">{file.name}</span>
                      <span className="dim">{file.size >= 1024 ? `${Math.round(file.size / 1024)} KB` : `${file.size} B`}</span>
                    </button>
                  ))}
                </div>
                <div className="binlog-events">
                  {events ? (
                    <>
                      <div className="tool-subbar">
                        <span className="dim">
                          {events.file} · {events.items?.length ?? 0} 个事件
                        </span>
                        <span className="warn-inline">
                          仅能查看事件类型，无法还原行数据
                        </span>
                      </div>
                      <table className="tool-table">
                        <thead>
                          <tr>
                            <th style={{ width: 90 }}>位置</th>
                            <th style={{ width: 160 }}>事件类型</th>
                            <th style={{ width: 70 }}>结束位置</th>
                            <th>说明</th>
                          </tr>
                        </thead>
                        <tbody>
                          {events.items?.map((event, index) => (
                            <tr key={index}>
                              <td className="mono dim">{event.pos}</td>
                              <td className="mono">
                                <span className={`event-badge ${event.eventType.includes('Write') ? 'ev-write' : event.eventType.includes('Delete') ? 'ev-delete' : event.eventType.includes('Update') ? 'ev-update' : ''}`}>
                                  {event.eventType}
                                </span>
                              </td>
                              <td className="mono dim">{event.endPos}</td>
                              <td className="sql-cell">
                                <div className="sql-clip" title={event.info}>
                                  {event.info || '-'}
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </>
                  ) : (
                    <div className="placeholder">
                      <Icon name="external" size={22} />
                      <div>左侧选择一个 binlog 文件查看事件</div>
                    </div>
                  )}
                </div>
              </div>
            </>
          ) : (
            <div className="tool-empty">
              <Icon name="warning" size={24} />
              <div className="big">{binlog.reason}</div>
              {binlog.hint ? <div className="mono hint-block">{binlog.hint}</div> : null}
              {/* binlog 是启动参数，运行时开不了，给出可直接粘贴的配置片段 */}
              <div className="switch-row">
                <button
                  className="btn sm"
                  onClick={() => {
                    const configFile = binlog.configFile || 'my.ini / my.cnf'
                    const snippet = [
                      `# ${configFile} 的 [mysqld] 段`,
                      'log-bin=mysql-bin',
                      'binlog_format=ROW',
                      'binlog_row_image=FULL',
                      'server-id=1',
                    ].join('\n')
                    void navigator.clipboard.writeText(snippet)
                    toast.ok('配置片段已复制，改完重启 MySQL 生效')
                  }}
                  data-action="copy-binlog-config"
                >
                  复制配置片段
                </button>
                <span className="dim">改完需要重启实例，运行时无法开启</span>
              </div>
            </div>
          )
        ) : null}
        {/* ---------- 自动回滚 ---------- */}
        {tab === 'rollback' ? (
          <RollbackSection
            connectionId={conn.id}
            database={database}
            driver={conn.driver}
            info={rollbackInfo}
            loading={rollbackLoading}
            onRefresh={() => void loadRollback()}
            onDone={() => {
              void loadRollback()
              if (canBinlog || isMysql) void loadBinlog()
              if (activeFile) void openFile(activeFile)
            }}
            onLoadSql={onLoadSql}
          />
        ) : null}
      </div>
    </div>
  )
}
