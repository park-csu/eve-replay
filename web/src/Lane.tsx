import type { CSSProperties, ReactNode } from 'react'

export function Lane({
  label,
  children,
  className = '',
  style,
}: {
  label: ReactNode
  children: ReactNode
  className?: string
  style?: CSSProperties
}) {
  return (
    <div className={'lane ' + className} style={style}>
      <div className="lane-label">{label}</div>
      <div className="lane-track">{children}</div>
    </div>
  )
}
