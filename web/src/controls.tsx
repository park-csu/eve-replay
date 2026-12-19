import { useEffect, useId, useRef, type ReactNode } from 'react'
import { ChevronDown, X, type LucideIcon } from 'lucide-react'

export function ItemIcon({ id, render = false }: { id: number; render?: boolean }) {
  const file = render ? id + '-render.jpg' : id + '.png'
  return <img className="item-icon" src={'/assets/eve/' + file} alt="" draggable={false} />
}

export function Icon({
  label,
  icon: Svg,
  action,
  active = false,
  disabled = false,
  size = 17,
  className = '',
  children,
}: {
  label: string
  icon: LucideIcon
  action: () => void
  active?: boolean
  disabled?: boolean
  size?: number
  className?: string
  children?: ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={action}
      className={'icon ' + className + (active ? ' active' : '')}
    >
      <Svg size={size} aria-hidden="true" />
      {children}
    </button>
  )
}

export function Dialog({
  title,
  close,
  children,
  className = '',
}: {
  title: string
  close: () => void
  children: ReactNode
  className?: string
}) {
  const ref = useRef<HTMLDialogElement>(null),
    id = useId()
  useEffect(() => {
    const node = ref.current!
    node.showModal()
    return () => node.close()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-labelledby={id}
      className={className}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <div className="dialog-content">
        <div className="dialog-title">
          <h2 id={id}>{title}</h2>
          <Icon icon={X} label="닫기" action={close} />
        </div>
        {children}
      </div>
    </dialog>
  )
}

export function Choice({
  value,
  onChange,
  label,
  children,
  icon: Svg,
  className = '',
}: {
  value: string
  onChange: (v: string) => void
  label: string
  children: ReactNode
  icon?: LucideIcon
  className?: string
}) {
  return (
    <label className={'choice ' + className + (value ? ' chosen' : '')}>
      {Svg && <Svg size={14} />}
      <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
        {children}
      </select>
      <ChevronDown className="drop" size={13} />
    </label>
  )
}
