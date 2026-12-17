import { Icon } from './Icon'

interface Props {
  title: string
  detail?: string
  percent?: number | null
  state?: 'running' | 'done' | 'error'
}

/** 导入 / 导出的通用进度条 */
export function TransferProgress({ title, detail, percent, state = 'running' }: Props) {
  const effective = state === 'done' ? 100 : percent
  const width = effective == null ? undefined : Math.max(2, Math.min(100, effective))
  const indeterminate = state === 'running' && effective == null
  return (
    <div
      className="transfer-progress"
      data-transfer-state={state}
      data-transfer-percent={effective ?? ''}
    >
      <div className="transfer-progress-title">
        {state === 'done' ? (
          <Icon name="check" size={13} />
        ) : state === 'error' ? (
          <Icon name="warning" size={13} />
        ) : (
          <Icon name="spinner" size={13} className="spin" />
        )}
        <span>{title}</span>
      </div>
      <div className="transfer-progress-track">
        <div
          className={`transfer-progress-bar ${indeterminate ? 'indeterminate' : ''} ${
            state === 'error' ? 'error' : ''
          }`}
          style={width == null ? undefined : { width: `${width}%` }}
        />
      </div>
      {detail ? <div className="transfer-progress-detail">{detail}</div> : null}
    </div>
  )
}
