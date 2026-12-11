import type { DriverId } from '../types'
import { Icon } from './Icon'
import { DRIVER_LOGOS } from './driver-logos'

/** 驱动图标：品牌 SVG，或字标（没有官方矢量图的达梦） */
export function DriverLogo({ id, size = 40 }: { id: DriverId; size?: number }) {
  const logo = DRIVER_LOGOS[id]
  if (!logo) return <Icon name="database" size={Math.round(size * 0.8)} />

  if (logo.text) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        role="img"
        aria-label={id}
        focusable="false"
        style={{ display: 'block' }}
      >
        <rect x="1" y="1" width="22" height="22" rx="5.5" fill={logo.color} />
        <text
          x="12"
          y="15.9"
          textAnchor="middle"
          fontSize={logo.text.length > 1 ? 8.6 : 10}
          fontWeight="700"
          fill="#fff"
          fontFamily="Inter, system-ui, -apple-system, 'Segoe UI', sans-serif"
        >
          {logo.text}
        </text>
      </svg>
    )
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      role="img"
      aria-label={id}
      focusable="false"
      style={{ display: 'block', fill: logo.color }}
    >
      <path d={logo.path} />
    </svg>
  )
}
