import type { ContentMode } from '../types'

export const CONTENT_MODE_OPTIONS: { value: ContentMode; label: string }[] = [
  { value: 'all', label: '表结构 + 数据' },
  { value: 'schema', label: '只表结构' },
  { value: 'data', label: '只数据' },
]

interface Props {
  value: ContentMode
  onChange: (value: ContentMode) => void
  disabled?: boolean
  title?: string
  hint?: string
  name?: string
}

/**
 * 导出 / 导入 SQL 文件时的内容选择：表结构 / 数据 / 两者都选。
 * 只对 SQL 文件生效；CSV / JSON 导出只有数据。
 */
export function ContentModePicker({
  value,
  onChange,
  disabled,
  title = '内容',
  hint,
  name = 'content-mode',
}: Props) {
  return (
    <div className="wizard-section" data-content-mode-picker>
      <div className="wizard-title">{title}</div>
      <div className="format-list" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
        {CONTENT_MODE_OPTIONS.map((option) => (
          <label className={`format-item ${value === option.value ? 'active' : ''}`} key={option.value}>
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={value === option.value}
              disabled={disabled}
              onChange={() => onChange(option.value)}
            />
            <span>{option.label}</span>
          </label>
        ))}
      </div>
      <div className="designer-hint">
        {hint ||
          '只表结构只处理 CREATE / ALTER / DROP 等结构语句；只数据只处理 INSERT / UPDATE / DELETE 等数据语句；SET / USE 等会话语句两种模式都保留。'}
      </div>
    </div>
  )
}
