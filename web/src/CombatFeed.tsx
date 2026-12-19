import { memo, useCallback, useMemo } from 'react'
import { ArrowDownLeft, ArrowUpRight, ChevronLeft, ChevronRight, Radar, UserRound } from 'lucide-react'
import {
  combatLog,
  energyDetails,
  filterKeys,
  filterLog,
  iconFor,
  logFilters,
  logPosition,
  participants,
  type LogEntry,
  type LogFilter,
} from './combatLog'
import { number, stamp, type Combat, type Jump } from './model'
import { Icon, ItemIcon } from './controls'
import { FilterPopup } from './FilterPopup'
import { FollowButton, Rows } from './Rows'

function describe({ event, lines, amount }: LogEntry): {
  label: string
  detail: string
  value?: string
} {
  const who = participants(event)
  const ship = (event.source && event.source_ship) || (event.target && event.target_ship)
  const contact = [who, ship].filter(Boolean).join(' · ')
  switch (event.kind) {
    case 'energy':
      return { ...energyDetails(event), detail: contact }
    case 'warp':
      return { label: 'Warp disruption attempt', detail: contact }
    case 'scramble':
      return { label: 'Warp scramble attempt', detail: contact }
    default:
      return {
        label: who,
        detail: [event.module || ship, lines.length === 1 && event.hit].filter(Boolean).join(' · '),
        value: event.kind === 'miss' ? 'Miss' : amount !== null ? number(amount) : '–',
      }
  }
}

const EventRow = memo(function EventRow({
  entry,
  offset,
  jump,
}: {
  entry: LogEntry
  offset?: number
  jump: Jump
}) {
  const { event: e, lines, filter } = entry
  const current = offset !== undefined
  const { label, detail, value } = describe(entry)
  return (
    <button
      className={'feed-row combat-row ' + e.kind + (current ? ' on' : '')}
      aria-current={current ? 'time' : undefined}
      data-ms={e.ms}
      data-filter={filter}
      onClick={() => jump(e.ms)}
      title={[stamp(e.ms, true) + ' · ' + logFilters[filter].label, e.observer, ...lines]
        .filter(Boolean)
        .join('\n')}
    >
      <time>
        {stamp(e.ms)}
        {current && offset !== 0 && (
          <small>
            {offset > 0 ? '+' : ''}
            {offset}s
          </small>
        )}
      </time>
      <ItemIcon id={iconFor(entry)} />
      <span className="event-body">
        <strong>{label}</strong>
        <span>{detail}</span>
      </span>
      {value && (
        <span className="event-value">
          {lines.length > 1 && <small>×{lines.length}</small>}
          {e.kind === 'dealt' && <ArrowUpRight size={13} aria-label="Damage Dealt" />}
          {e.kind === 'taken' && <ArrowDownLeft size={13} aria-label="Damage Taken" />}
          {value}
        </span>
      )}
    </button>
  )
})

interface CombatFeedProps {
  events: Combat[]
  selected: LogFilter[]
  setSelected: (filters: LogFilter[]) => void
  follow: boolean
  setFollow: (value: boolean) => void
  pilot: string
  time: number
  jump: Jump
}

export function CombatFeed({
  events,
  selected,
  setSelected,
  pilot,
  time,
  jump,
  follow,
  setFollow,
}: CombatFeedProps) {
  const all = useMemo(() => combatLog(events), [events])
  const counts = useMemo(() => {
    const result = new Map<LogFilter, number>()
    for (const { filter } of all) result.set(filter, (result.get(filter) ?? 0) + 1)
    return result
  }, [all])
  const entries = useMemo(() => filterLog(all, selected), [all, selected])
  const allSelected = selected.length === filterKeys.length
  const toggleLabel = allSelected ? '전체 해제' : '전체 선택'
  const { current, next, previous } = logPosition(entries, time)
  const closest = entries[current]?.event.ms
  const seek = useCallback(
    (ms: number) => {
      setFollow(true)
      jump(ms)
    },
    [jump, setFollow],
  )
  function select(next: LogFilter[]) {
    setSelected(next)
    setFollow(true)
  }
  return (
    <>
      {pilot && (
        <div className="pilot-context">
          <UserRound size={13} />
          <span>{pilot}</span>
        </div>
      )}
      <div className="filters log-tools">
        <FilterPopup counts={counts} selected={selected} onChange={select} />
        <button
          className="filter-all"
          aria-pressed={allSelected}
          title={toggleLabel}
          onKeyDown={(e) => {
            if (e.key === ' ') e.stopPropagation()
          }}
          onClick={() => select(allSelected ? [] : filterKeys)}
        >
          전체
        </button>
        <span className="log-count">{number(entries.length)}건</span>
        <div className="spacer" />
        <Icon
          icon={ChevronLeft}
          label="이전 이벤트"
          disabled={previous < 0}
          action={() => seek(entries[previous].event.ms)}
        />
        <Icon
          icon={ChevronRight}
          label="다음 이벤트"
          disabled={next >= entries.length}
          action={() => seek(entries[next].event.ms)}
        />
        <FollowButton follow={follow} setFollow={setFollow} />
      </div>
      <Rows
        current={current}
        count={entries.length}
        follow={follow}
        setFollow={setFollow}
        filterKey={selected.join(',') + '/' + pilot}
        render={(i) => {
          const entry = entries[i]
          const offset = entry.event.ms === closest ? Math.round((closest - time) / 1000) : undefined
          return <EventRow key={entry.event.id} entry={entry} offset={offset} jump={seek} />
        }}
        empty={
          <div className="empty">
            <Radar size={24} />
            {!selected.length
              ? '필터에서 표시할 이벤트를 선택하세요.'
              : all.length
                ? '선택한 필터에 맞는 기록이 없습니다.'
                : '표시할 이벤트가 없습니다.'}
          </div>
        }
      />
    </>
  )
}
