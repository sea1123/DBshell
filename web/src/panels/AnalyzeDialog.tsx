import { useEffect, useState } from 'react'
import type { Connection } from '../types'
import { api } from '../api'
import { Modal } from '../components/Modal'
import { Icon } from '../components/Icon'

interface Props {
  conn: Connection
  database: string
  sql: string
  onClose: () => void
  onLoadSql?: (sql: string) => void
}

type Analysis = Awaited<ReturnType<typeof api.analyze>>

/** SQL 性能分析：展示执行计划、扫描方式与优化建议 */
export function AnalyzeDialog({ conn, database, sql, onClose }: Props) {
  const [result, setResult] = useState<Analysis | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [showRaw, setShowRaw] = useState(false)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    api
      .analyze({ connectionId: conn.id, database, sql })
      .then((response) => {
        if (!cancelled) setResult(response)
      })
      .catch((err) => {
        if (!cancelled) setError((err as Error).message)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [conn.id, database, sql])

  return (
    <Modal
      title="SQL 性能分析"
      subtitle={`${database} · 只做 EXPLAIN，不会真正执行查询`}
      onClose={onClose}
      width={980}
      footer={
        <>
          <button className="btn sm" onClick={() => setShowRaw((value) => !value)} disabled={!result?.available}>
            {showRaw ? '看表格视图' : '看原始计划'}
          </button>
          <div style={{ flex: 1 }} />
          <button className="btn sm" onClick={onClose}>
            关闭
          </button>
        </>
      }
    >
      <pre className="analyze-sql">{sql}</pre>

      {loading ? (
        <div className="placeholder" style={{ minHeight: 160 }}>
          <Icon name="spinner" size={20} className="spin" />
          <div>正在分析执行计划…</div>
        </div>
      ) : error ? (
        <div className="test-result err">
          <Icon name="warning" size={14} />
          <span>{error}</span>
        </div>
      ) : !result?.available ? (
        <div className="tool-empty">
          <Icon name="warning" size={22} />
          <div className="big">{result?.reason || '无法获取执行计划'}</div>
        </div>
      ) : (
        <>
          {result.warnings.length ? (
            <div className="analyze-warnings">
              {result.warnings.map((warning, index) => (
                <div className="analyze-warning" key={index}>
                  <Icon name="warning" size={13} />
                  <span>{warning}</span>
                </div>
              ))}
            </div>
          ) : (
            <div className="analyze-ok">
              <Icon name="check" size={13} />
              <span>没有发现明显的性能问题（没有全表扫描或临时表）</span>
            </div>
          )}

          {result.scan?.length ? (
            <>
              <div className="tool-section-title">访问情况</div>
              <table className="tool-table">
                <thead>
                  <tr>
                    <th style={{ width: 180 }}>表</th>
                    <th style={{ width: 130 }}>访问方式</th>
                    <th style={{ width: 150 }}>使用的索引</th>
                    <th style={{ width: 110 }}>扫描行数</th>
                    <th style={{ width: 110 }}>过滤后行数</th>
                  </tr>
                </thead>
                <tbody>
                  {result.scan.map((item, index) => (
                    <tr key={index}>
                      <td className="mono">{item.table || '-'}</td>
                      <td>
                        <span className={`access-badge ${item.accessType === 'ALL' ? 'bad' : 'good'}`}>
                          {item.accessType || '-'}
                        </span>
                      </td>
                      <td className="mono dim">{item.key || '（无）'}</td>
                      <td className="mono">{item.rowsExamined ?? '-'}</td>
                      <td className="mono dim">{item.rowsProduced ?? '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          ) : null}

          <div className="tool-section-title">{showRaw ? '原始执行计划' : '执行计划明细'}</div>
          {showRaw || result.format !== 'json' ? (
            <pre className="analyze-plan">
              {result.plan ? JSON.stringify(result.plan, null, 2) : (result.text || []).join('\n')}
            </pre>
          ) : (
            <pre className="analyze-plan">{(result.text || []).join('\n') || JSON.stringify(result.plan, null, 2)}</pre>
          )}
        </>
      )}
    </Modal>
  )
}