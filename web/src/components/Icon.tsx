import type { CSSProperties, ReactNode } from 'react'

export type IconName =
  | 'plus' | 'edit' | 'trash' | 'play' | 'copy' | 'download' | 'search' | 'close'
  | 'chevron-right' | 'chevron-down' | 'chevron-up' | 'database' | 'table' | 'view' | 'schema'
  | 'refresh' | 'plug' | 'check' | 'warning' | 'info' | 'spinner' | 'more' | 'eye'
  | 'eye-off' | 'lock' | 'terminal' | 'columns' | 'save' | 'external' | 'fn' | 'trigger'
  | 'upload' | 'code' | 'calendar' | 'dbshell'

const paths: Record<IconName, ReactNode> = {
  plus: <path d="M8 3.5v9M3.5 8h9" />,
  edit: (
    <>
      <path d="M11.2 2.8l2 2L6.4 11.6l-2.6.6.6-2.6 6.8-6.6z" />
      <path d="M9.6 4.4l2 2" />
    </>
  ),
  trash: (
    <>
      <path d="M2.8 4.4h10.4" />
      <path d="M5.6 4.4V3.2c0-.5.4-.9.9-.9h3c.5 0 .9.4.9.9v1.2" />
      <path d="M4.2 4.4l.6 8.1c0 .5.5.9 1 .9h4.4c.5 0 1-.4 1-.9l.6-8.1" />
    </>
  ),
  play: <path d="M4.8 3.2l7 4.8-7 4.8V3.2z" />,
  copy: (
    <>
      <rect x="5.6" y="5.6" width="7.6" height="7.6" rx="1.4" />
      <path d="M10.4 3.2H4.2c-.6 0-1 .4-1 1v6.2" />
    </>
  ),
  download: (
    <>
      <path d="M8 3v7" />
      <path d="M5 7.6L8 10.6l3-3" />
      <path d="M3.2 12.4h9.6" />
    </>
  ),
  search: (
    <>
      <circle cx="7.2" cy="7.2" r="4" />
      <path d="M10.2 10.2l3 3" />
    </>
  ),
  close: <path d="M4 4l8 8M12 4l-8 8" />,
  'chevron-right': <path d="M6 3.5L10.5 8 6 12.5" />,
  'chevron-down': <path d="M3.5 6L8 10.5 12.5 6" />,
  database: (
    <>
      <ellipse cx="8" cy="4.2" rx="4.6" ry="1.9" />
      <path d="M3.4 4.2v7.6c0 1 2 1.9 4.6 1.9s4.6-.9 4.6-1.9V4.2" />
      <path d="M3.4 8c0 1 2 1.9 4.6 1.9s4.6-.9 4.6-1.9" />
    </>
  ),
  table: (
    <>
      <rect x="2.6" y="3.2" width="10.8" height="9.6" rx="1.2" />
      <path d="M2.6 6.4h10.8M6.6 6.4v6.4" />
    </>
  ),
  view: (
    <>
      <path d="M1.8 8s2.4-4.2 6.2-4.2S14.2 8 14.2 8s-2.4 4.2-6.2 4.2S1.8 8 1.8 8z" />
      <circle cx="8" cy="8" r="1.7" />
    </>
  ),
  schema: (
    <>
      <rect x="2.6" y="2.8" width="10.8" height="4" rx="1" />
      <rect x="2.6" y="9.2" width="10.8" height="4" rx="1" />
    </>
  ),
  refresh: (
    <>
      <path d="M13 8a5 5 0 1 1-1.6-3.7" />
      <path d="M13.4 2.6v2.8h-2.8" />
    </>
  ),
  plug: (
    <>
      <path d="M6 2.6v3.2M10 2.6v3.2" />
      <path d="M4.4 5.8h7.2v1.6a3.6 3.6 0 0 1-3.6 3.6 3.6 3.6 0 0 1-3.6-3.6V5.8z" />
      <path d="M8 11v2.4" />
    </>
  ),
  check: <path d="M3.2 8.4l3 3 6.6-6.8" />,
  warning: (
    <>
      <path d="M8 2.2l6 10.6H2L8 2.2z" />
      <path d="M8 6.2v3M8 11.2v.1" />
    </>
  ),
  info: (
    <>
      <circle cx="8" cy="8" r="6" />
      <path d="M8 7.4v4M8 4.8v.1" />
    </>
  ),
  spinner: <path d="M8 2.2a5.8 5.8 0 1 1-5.8 5.8" />,
  more: (
    <>
      <circle cx="3.6" cy="8" r="1.1" />
      <circle cx="8" cy="8" r="1.1" />
      <circle cx="12.4" cy="8" r="1.1" />
    </>
  ),
  eye: (
    <>
      <path d="M1.8 8s2.4-4.2 6.2-4.2S14.2 8 14.2 8s-2.4 4.2-6.2 4.2S1.8 8 1.8 8z" />
      <circle cx="8" cy="8" r="1.7" />
    </>
  ),
  'eye-off': (
    <>
      <path d="M6.3 4.1A6.9 6.9 0 0 1 8 3.8c3.8 0 6.2 4.2 6.2 4.2a11 11 0 0 1-2.2 2.6M9.9 11.8A6.5 6.5 0 0 1 8 12.2C4.2 12.2 1.8 8 1.8 8a11 11 0 0 1 2.6-3" />
      <path d="M2.4 2.4l11.2 11.2" />
    </>
  ),
  lock: (
    <>
      <rect x="3.6" y="7" width="8.8" height="6.2" rx="1.2" />
      <path d="M5.8 7V5.4a2.2 2.2 0 0 1 4.4 0V7" />
    </>
  ),
  terminal: (
    <>
      <rect x="2" y="3" width="12" height="10" rx="1.4" />
      <path d="M4.8 6.4l1.8 1.8-1.8 1.8M8.6 10.4h2.8" />
    </>
  ),
  calendar: (
    <g>
      <rect x="2.6" y="3.6" width="10.8" height="9.8" rx="1.4" />
      <path d="M2.6 6.6h10.8" />
      <path d="M5.6 2.2v2.6M10.4 2.2v2.6" />
    </g>
  ),
  columns: (
    <>
      <rect x="2.6" y="3.2" width="10.8" height="9.6" rx="1.2" />
      <path d="M6.2 3.2v9.6M9.8 3.2v9.6" />
    </>
  ),
  save: (
    <>
      <path d="M2.8 3.4c0-.4.3-.8.8-.8h7.2l2.4 2.4v7.6c0 .4-.3.8-.8.8H3.6a.8.8 0 0 1-.8-.8V3.4z" />
      <path d="M5.4 2.6v3.6h4.6V2.6M5.4 13.4V9.6h5.2v3.8" />
    </>
  ),
  external: (
    <>
      <path d="M9.4 2.8h3.8v3.8" />
      <path d="M13.2 2.8L7.4 8.6" />
      <path d="M12.2 9.6v3c0 .4-.4.8-.8.8H3.6a.8.8 0 0 1-.8-.8V4.6c0-.4.4-.8.8-.8h3" />
    </>
  ),
  fn: (
    <>
      <path d="M10.6 3.2c-1.4-.5-2.6.3-2.8 1.8L6.6 12.2c-.2 1.4-1.2 2-2.4 1.6" />
      <path d="M5.6 6.4h5" />
    </>
  ),
  trigger: (
    <>
      <path d="M9.2 2.2L4.4 9.2h3l-1.2 4.6 5-7.2h-3l1-4.4z" />
    </>
  ),

  upload: (
    <>
      <path d="M8 10.5V2.6" />
      <path d="M4.8 5.6L8 2.4l3.2 3.2" />
      <path d="M2.6 10.2v2.2a1 1 0 0 0 1 1h8.8a1 1 0 0 0 1-1v-2.2" />
    </>
  ),

  code: (
    <>
      <path d="M5.4 4.4L2 8l3.4 3.6" />
      <path d="M10.6 4.4L14 8l-3.4 3.6" />
    </>
  ),

  'chevron-up': <path d="M3.6 10L8 5.6l4.4 4.4" />,

  /** 软件图标（数据库 + 命令行提示符）的黑白线条版 */
  dbshell: (
    <>
      <ellipse cx="8" cy="3.2" rx="4.9" ry="1.8" />
      <path d="M3.1 3.2v9.6c0 1 2.2 1.8 4.9 1.8s4.9-.8 4.9-1.8V3.2" />
      <path d="M5.1 7.7l1.8 1.6-1.8 1.6" />
      <path d="M8 10.6h3.2" />
    </>
  ),
}

interface IconProps {
  name: IconName
  size?: number
  className?: string
  style?: CSSProperties
  strokeWidth?: number
}

export function Icon({ name, size = 16, className, style, strokeWidth = 1.6 }: IconProps) {
  return (
    <svg
      className={className ? `icon ${className}` : 'icon'}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      style={style}
      aria-hidden="true"
      focusable="false"
    >
      {paths[name]}
    </svg>
  )
}