import { useId, useRef, useState } from 'react'
import { ChevronDown, ChevronUp, ListFilter, X } from 'lucide-react'
import { filterKeys, logFilters, type LogFilter } from './combatLog'
import { number } from './model'
import { Icon, ItemIcon } from './controls'

export function FilterPopup({
  counts,
  selected,
  options = filterKeys,
  title = '이벤트 필터',
  label = '필터',
  onChange,
}: {
  counts: Map<LogFilter, number>
  selected: LogFilter[]
  options?: LogFilter[]
  title?: string
  label?: string
  onChange: (next: LogFilter[]) => void
}) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const allSelected = selected.length === options.length
  const summary = allSelected
    ? '모든 이벤트 선택됨'
    : selected.map((key) => logFilters[key].label).join(' · ') || '선택한 필터 없음'
  return (
    <div
      className="filter-picker"
      onKeyDown={(e) => {
        // Keep Space and Escape local to the popup instead of triggering playback shortcuts.
        if (e.key === ' ' || popup.current?.matches(':popover-open')) e.stopPropagation()
      }}
      onBlur={(e) => {
        if (open && e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) {
          popup.current?.hidePopover()
        }
      }}
    >
      <button
        className="filter-toggle"
        ref={trigger}
        aria-label={label}
        title={summary}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={id}
        popoverTarget={id}
      >
        <ListFilter size={15} />
        필터
        <span className="filter-badge">{selected.length}</span>
        {open ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
      </button>
      <div
        className="filter-popup"
        id={id}
        ref={popup}
        popover="auto"
        role="dialog"
        aria-labelledby={id + '-title'}
        tabIndex={-1}
        onBeforeToggle={(e) => {
          // Showing or hiding tracks can move the toolbar while the user is selecting filters.
          if (e.newState !== 'open') return
          const anchor = trigger.current!.getBoundingClientRect()
          e.currentTarget.style.setProperty('--trigger-left', anchor.left + 'px')
          e.currentTarget.style.setProperty('--trigger-top', anchor.top + 'px')
        }}
        onToggle={(e) => {
          setOpen(e.newState === 'open')
          if (e.newState !== 'open') return
          const panel = e.currentTarget
          const first =
            panel.querySelector<HTMLButtonElement>('button[aria-pressed="true"]') ??
            panel.querySelector<HTMLButtonElement>('.log-filters button')
          first?.focus({ preventScroll: true })
        }}
      >
        <div className="filter-heading">
          <h2 id={id + '-title'}>{title}</h2>
          <button className="text-action" onClick={() => onChange(allSelected ? [] : options)}>
            {allSelected ? '전체 해제' : '전체 선택'}
          </button>
          <Icon icon={X} size={16} label="필터 닫기" action={() => popup.current?.hidePopover()} />
        </div>
        <div className="log-filters">
          {options.map((key) => {
            const { label, icon } = logFilters[key]
            // The Warrior I icon has a green corner badge. Its render shows the same drone without it.
            const useRender = key === 'droneHit' || key === 'droneMiss'
            const count = counts.get(key) ?? 0
            const active = selected.includes(key)
            return (
              <button
                key={key}
                aria-label={label}
                aria-pressed={active}
                onClick={() => onChange(active ? selected.filter((k) => k !== key) : [...selected, key])}
              >
                <ItemIcon id={icon} render={useRender} />
                {label}
                <small>{number(count)}</small>
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}
