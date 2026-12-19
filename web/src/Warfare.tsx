import { memo, useId } from 'react'
import { ArrowDownLeft, ArrowUpRight, X } from 'lucide-react'
import { dps, sampleAt, type Sample, type series } from './analysis'
import {
  attemptDirections,
  logFilters,
  participants,
  type AttemptGroup,
  type WarpAttempt,
} from './combatLog'
import { ItemIcon } from './controls'
import { Graph, type Axis } from './Graph'
import { Lane } from './Lane'
import { stamp, type Jump } from './model'

function TackleIcon({
  kind,
  marker = false,
  outgoing,
  incoming,
}: { kind: WarpAttempt['kind']; marker?: boolean } & ReturnType<typeof attemptDirections>) {
  return (
    <span className="tackle-icon" aria-hidden>
      {marker ? (
        <span className="tackle-letter">{kind === 'scramble' ? 'S' : 'D'}</span>
      ) : (
        <ItemIcon id={logFilters[kind].icon} />
      )}
      {outgoing && <ArrowUpRight className="dealt" size={11} viewBox="4 4 16 16" strokeWidth={2.5} />}
      {incoming && <ArrowDownLeft className="taken" size={11} viewBox="4 4 16 16" strokeWidth={2.5} />}
    </span>
  )
}

function WarpMarker({ primary, events, x, jump }: AttemptGroup & { jump: Jump }) {
  const id = useId()
  const { label } = logFilters[primary.kind]
  const grouped = events.length > 1
  const directions = attemptDirections(events)
  const direction = [directions.outgoing && '↗ 내가 시도', directions.incoming && '↙ 상대가 시도']
    .filter(Boolean)
    .join(' · ')
  const description = (e: WarpAttempt) =>
    stamp(e.ms, true) + ' · ' + logFilters[e.kind].label + ' · ' + e.text
  return (
    <>
      <button
        className="warp-marker"
        style={{ left: x, anchorName: '--warp-' + id }}
        data-kind={primary.kind}
        data-ms={primary.ms}
        data-count={events.length}
        onClick={() => jump(primary.ms)}
        onKeyDown={(e) => {
          if (e.key === ' ') e.stopPropagation()
        }}
        popoverTarget={grouped ? id : undefined}
        aria-haspopup={grouped ? 'dialog' : undefined}
        aria-label={[label + ' ' + stamp(primary.ms, true), grouped && events.length + '건', direction]
          .filter(Boolean)
          .join(' · ')}
        title={[direction, ...events.map(description)].filter(Boolean).join('\n')}
      >
        <TackleIcon marker kind={primary.kind} {...directions} />
        {grouped && (
          <small style={{ fontSize: Math.min(10, 24 / String(events.length).length) }}>
            {events.length}
          </small>
        )}
      </button>
      {grouped && (
        <div
          className="warp-choices"
          popover="auto"
          id={id}
          role="dialog"
          aria-label="Tackle"
          style={{ positionAnchor: '--warp-' + id }}
          onToggle={(e) => {
            if (e.newState === 'open')
              e.currentTarget
                .querySelector<HTMLButtonElement>('.warp-choice[aria-current]')
                ?.focus({ preventScroll: true })
          }}
          onBlur={(e) => {
            if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget))
              e.currentTarget.hidePopover()
          }}
          onKeyDown={(e) => e.stopPropagation()}
          onWheel={(e) => e.stopPropagation()}
        >
          <div className="filter-heading">
            <h2>Tackle · {events.length}건</h2>
            <button
              className="icon"
              aria-label="이벤트 닫기"
              popoverTarget={id}
              popoverTargetAction="hide"
            >
              <X size={16} />
            </button>
          </div>
          {events.map((e) => (
            <button
              key={e.id}
              data-kind={e.kind}
              data-ms={e.ms}
              aria-current={e === primary ? 'time' : undefined}
              title={description(e)}
              className="warp-choice"
              popoverTarget={id}
              popoverTargetAction="hide"
              onClick={() => jump(e.ms)}
            >
              <TackleIcon kind={e.kind} {...attemptDirections([e])} />
              <span>
                <strong>{logFilters[e.kind].label}</strong>
                {participants(e)}
              </span>
              <time>{stamp(e.ms, true)}</time>
            </button>
          ))}
        </div>
      )}
    </>
  )
}

export const WarpTrack = memo(function WarpTrack({
  groups,
  jump,
}: {
  groups: AttemptGroup[]
  jump: Jump
}) {
  return (
    <Lane
      className="warp-lane"
      label={
        <>
          <ItemIcon id={logFilters.scramble.icon} />
          Tackle
        </>
      }
    >
      {groups.map((group) => (
        <WarpMarker key={group.primary.id} {...group} jump={jump} />
      ))}
    </Lane>
  )
})

export const TackleSummary = memo(function TackleSummary({ events }: { events: WarpAttempt[] }) {
  const scrambles = events.filter((e) => e.kind === 'scramble').length
  return (['scramble', 'warp'] as const).map((kind) => {
    const count = kind === 'scramble' ? scrambles : events.length - scrambles
    if (!count) return null
    const { label, icon } = logFilters[kind]
    return (
      <div key={kind} className="peek-tackle" data-kind={kind}>
        <ItemIcon id={icon} />
        <span>{label}</span>
        {events.length > 1 && <small>×{count}</small>}
      </div>
    )
  })
})

export function CapacitorRate({ sample, unit = false }: { sample: Sample; unit?: boolean }) {
  const net = sample.dealt - sample.taken
  const amount = dps(Math.abs(net))
  const sign = amount === '0' ? '' : net > 0 ? '+' : '−'
  const rate = sign + amount
  return (
    <b className={sign === '' ? 'cap-zero' : net > 0 ? 'cap-gain' : 'cap-loss'} title={rate + ' GJ/s'}>
      {rate}
      {unit && ' GJ/s'}
    </b>
  )
}

export function CapacitorTrack({
  data,
  axis,
  time,
}: {
  data: ReturnType<typeof series>
  axis: Axis
  time: number
}) {
  const sample = sampleAt(data.points, time)
  return (
    <Lane
      className="capacitor-lane"
      label={
        <>
          <ItemIcon id={logFilters.energy.icon} />
          <span>Capacitor Warfare</span>
          <CapacitorRate sample={sample} />
        </>
      }
    >
      <div className="cap-gain">
        <Graph mirrored metric="dealt" axis={axis} {...data} />
      </div>
      <div className="cap-loss">
        <Graph mirrored metric="taken" axis={axis} {...data} />
      </div>
    </Lane>
  )
}
