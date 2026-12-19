import { memo, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from 'react'
import {
  Activity,
  ChevronDown,
  ChevronUp,
  RotateCcw,
  ArrowDownLeft,
  ArrowUpRight,
  AudioLines,
  StickyNote,
  StickyNotePlus,
  PenTool,
  UserRound,
  Maximize2,
  Minus,
  Plus,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import {
  clamp,
  groupTracks,
  memoLabel,
  number,
  speakerColor,
  stamp,
  upperBound,
  type Bookmark as Mark,
  type Combat,
  type Detail,
  type Fight,
  type Jump,
  type Loop,
  type Speech,
} from './model'
import { Graph, type Axis } from './Graph'
import { Lane } from './Lane'
import { CapacitorTrack, WarpTrack } from './Warfare'
import {
  groupAttempts,
  isWarpAttempt,
  timelineFilters,
  type AttemptGroup,
  type LogFilter,
} from './combatLog'
import { FilterPopup } from './FilterPopup'
import { series, sampleAt, dps, totals } from './analysis'
import { Icon, Choice } from './controls'
import { Preview } from './Preview'

const pos = (ms: number, axis: Axis) => ((ms - axis.start) * 100) / axis.span + '%'
const stepFor = (axis: Axis) =>
  [
    100, 200, 500, 1000, 2000, 5000, 10000, 15000, 30000, 60000, 120000, 300000, 600000, 1800000,
    3600000,
  ].find((step) => (step * axis.width) / axis.span > 78) ?? 3600000
const timeAt = (x: number, axis: Axis) =>
  Math.round(axis.start + axis.span * clamp(x / axis.width, 0, 1))

function Ticks({ axis }: { axis: Axis }) {
  const step = stepFor(axis)
  const marks = []
  const first = Math.ceil(axis.start / step) * step
  for (let ms = first; ms < axis.start + axis.span; ms += step) {
    marks.push(
      <span className="major" key={ms} style={{ left: pos(ms, axis) }}>
        <span>{step < 1000 ? stamp(ms, true).slice(0, -2) : stamp(ms)}</span>
      </span>,
    )
  }
  return <>{marks}</>
}

// Keep potentially long speech histories out of the frame-rate render loop.
const VoiceTrack = memo(function VoiceTrack({
  track,
  axis,
  jump,
  next,
  activeId,
}: {
  track: Speech[]
  axis: Axis
  jump: Jump
  next: number
  activeId?: number
}) {
  const { start, span } = axis
  const first = track[0],
    color = speakerColor(first.user_id)
  const nickname = track[Math.max(0, next - 1)].nickname
  return (
    <Lane
      className="voice-lane"
      label={
        <>
          <AudioLines size={14} />
          <button
            className="speaker-name"
            title={'다음 발화 · ' + nickname}
            onClick={() => jump((track[next] ?? first).start_ms)}
          >
            {nickname}
          </button>
        </>
      }
      style={{ color }}
    >
      {track
        .filter((s) => s.start_ms <= start + span && s.end_ms >= start)
        .map((s) => (
          <button
            key={s.id}
            aria-label={s.nickname + ' ' + stamp(s.start_ms)}
            className={'segment' + (s.id === activeId ? ' speaking' : '')}
            onClick={() => jump(s.start_ms)}
            title={s.nickname + ' · ' + stamp(s.start_ms, true) + ' – ' + stamp(s.end_ms, true)}
            style={{
              left: pos(s.start_ms, axis),
              width: ((s.end_ms - s.start_ms) * 100) / span + '%',
              color,
            }}
          />
        ))}
    </Lane>
  )
})
interface TimelineProps {
  pilot: string
  setPilot: (s: string) => void
  fight: Fight
  detail: Detail
  events: Combat[]
  time: number
  loop: Loop
  jump: Jump
  selectMark: (m: Mark) => void
  editMark: (m?: Mark) => void
  playing: boolean
  recording: boolean
}

export function Timeline({
  pilot,
  setPilot,
  fight,
  detail,
  events,
  time,
  loop,
  jump,
  selectMark,
  editMark,
  playing,
  recording,
}: TimelineProps) {
  const base = useRef<HTMLDivElement>(null)
  const lanes = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(800)
  const [zoom, setZoom] = useState(1)
  const [origin, setOrigin] = useState(0)
  const [hoverTarget, setHover] = useState<number | AttemptGroup | null>(null)
  const hover = typeof hoverTarget === 'number' ? hoverTarget : (hoverTarget?.primary.ms ?? null)
  const [moving, setMoving] = useState(false)
  const drag = useRef<{ mode: 'seek' | 'pan'; x: number; y: number; origin: number; id: number } | null>(
    null,
  )
  const { duration } = fight
  const span = duration / zoom
  const maxZoom = Math.max(1, Math.min(160, duration / 4000))
  const start = clamp(origin, 0, duration - span)
  const axis = useMemo(() => ({ start, span, width }), [start, span, width])
  const tracks = useMemo(() => groupTracks(detail.speech), [detail.speech])
  const stats = useMemo(() => totals(events), [events])
  const [seconds, setSeconds] = useState(() => {
    const last = Number(localStorage.getItem('seconds'))
    return [1, 5, 10, 30].includes(last) ? last : 10
  })
  const data = useMemo(() => series(events, seconds), [events, seconds])
  const [selected, setSelected] = useState(timelineFilters)
  const warfare = useMemo(() => {
    const attempts = events.filter(isWarpAttempt)
    const scrambles = attempts.filter((e) => e.kind === 'scramble').length
    const energy = events.filter((e) => e.kind === 'energy')
    const counts = new Map<LogFilter, number>([
      ['warp', attempts.length - scrambles],
      ['scramble', scrambles],
      ['energy', energy.length],
    ])
    return { attempts, energy, counts }
  }, [events])
  const attempts = useMemo(
    () => warfare.attempts.filter((e) => selected.includes(e.kind)),
    [warfare, selected],
  )
  const groups = useMemo(() => groupAttempts(attempts, axis), [attempts, axis])
  const capacitor = useMemo(() => series(warfare.energy, seconds, 'capacitor'), [warfare, seconds])
  const showCapacitor = selected.includes('energy') && capacitor.points.length > 1
  const sample = sampleAt(data.points, time)
  const [compact, setCompact] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const visible = expanded ? tracks : tracks.slice(0, 4)
  const [a, b] = loop
  useEffect(() => {
    const el = base.current!
    const observer = new ResizeObserver(() => setWidth(el.getBoundingClientRect().width || 1))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    // A horizontal scrub must not start an inertial scroll that consumes the
    // next tap. Leave vertical scroll and multi-touch gestures to the browser.
    const node = lanes.current!
    function scrub(e: TouchEvent) {
      const start = drag.current
      if (!start || e.touches.length !== 1 || !e.cancelable) return
      const finger = e.touches[0]
      if (Math.abs(finger.clientX - start.x) > Math.abs(finger.clientY - start.y)) e.preventDefault()
    }
    node.addEventListener('touchmove', scrub, { passive: false })
    return () => node.removeEventListener('touchmove', scrub)
  }, [])
  const previous = useRef(time)
  useEffect(() => {
    const moved = time !== previous.current
    previous.current = time
    if ((moved || playing) && !moving && zoom > 1 && (time < start || time > start + span))
      setOrigin(clamp(time - span * 0.12, 0, duration - span))
  }, [time, span, start, playing, zoom, duration, moving])
  function scale(proposed: number, pivot = time) {
    const next = clamp(proposed, 1, maxZoom)
    const newSpan = duration / next
    const fraction = clamp((pivot - start) / span, 0, 1)
    setZoom(next)
    setOrigin(clamp(pivot - newSpan * fraction, 0, duration - newSpan))
  }
  function position(e: { clientX: number }) {
    return timeAt(e.clientX - base.current!.getBoundingClientRect().left, axis)
  }
  function down(e: PointerEvent<HTMLDivElement>) {
    if ((e.target as Element).closest('button,.lane-label,.warp-choices') || e.button === 2) return
    if (e.clientX < base.current!.getBoundingClientRect().left) return
    e.currentTarget.setPointerCapture(e.pointerId)
    const mode = e.shiftKey || e.button === 1 ? 'pan' : 'seek'
    drag.current = { mode, x: e.clientX, y: e.clientY, origin: start, id: e.pointerId }
    setMoving(true)
    if (mode === 'seek') jump(position(e))
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    if (!drag.current && (e.target as Element).closest('.warp-choices')) {
      setHover(null)
      return
    }
    if (e.clientX < base.current!.getBoundingClientRect().left && !drag.current) {
      setHover(null)
      return
    }
    if (e.pointerType === 'mouse') {
      const marker = (e.target as Element).closest<HTMLElement>('.warp-marker')
      const group = marker && groups.find((g) => g.primary.ms === Number(marker.dataset.ms))
      setHover(group ?? position(e))
    }
    if (!drag.current || e.pointerId !== drag.current.id) return
    if (drag.current.mode === 'pan')
      setOrigin(
        clamp(drag.current.origin + ((drag.current.x - e.clientX) * span) / width, 0, duration - span),
      )
    else jump(position(e))
  }
  function release() {
    setMoving(false)
    drag.current = null
  }
  const ratio = (stepFor(axis) / span) * 100
  const bg = {
    '--step': ratio + '%',
    '--minor': ratio / 5 + '%',
    '--shift': ((-start % stepFor(axis)) / span) * width + 'px',
  } as CSSProperties
  return (
    <section className={'timeline' + (compact ? ' compact' : '')} aria-label="멀티트랙 타임라인">
      <div className="timeline-head">
        <button
          className="track-toggle"
          onClick={() => setCompact(!compact)}
          title={compact ? '트랙 펼치기' : '트랙 접기'}
        >
          <Activity size={16} />
          타임라인{compact ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
        </button>
        {fight.replay !== null && (
          <button className="replay-button" onClick={() => jump(0)} title="Replay 처음부터 보기">
            <RotateCcw size={13} />
            Replay {Math.round(fight.replay / 1000)}s
          </button>
        )}
        <time className="utc">{new Date(fight.start + time).toISOString().slice(11, 19)} UTC</time>
        <span className="window-label">이동 평균</span>
        <Choice
          value={String(seconds)}
          className="window"
          label="그래프 집계 구간"
          onChange={(s) => {
            setSeconds(+s)
            localStorage.setItem('seconds', s)
          }}
        >
          {[1, 5, 10, 30].map((n) => (
            <option key={n} value={n}>
              {n}초
            </option>
          ))}
        </Choice>
        <div className="summary">
          <FilterPopup
            title="타임라인 필터"
            label="타임라인 필터"
            options={timelineFilters}
            counts={warfare.counts}
            selected={selected}
            onChange={setSelected}
          />
          <Choice
            className="pilot-filter"
            icon={UserRound}
            label="Pilot 필터"
            value={pilot}
            onChange={setPilot}
          >
            <option value="">모든 Pilot</option>
            {fight.pilots.map((p) => (
              <option key={p} value={p}>
                {p}
                {fight.characters.includes(p) ? ' (나)' : ''}
              </option>
            ))}
          </Choice>
          <div className="figures">
            <span className="dealt" title="Damage Dealt">
              <ArrowUpRight size={15} />
              <em>Damage Dealt</em>
              <b>{number(stats.dealt)}</b>
            </span>
            <span className="taken" title="Damage Taken">
              <ArrowDownLeft size={15} />
              <em>Damage Taken</em>
              <b>{number(stats.taken)}</b>
            </span>
          </div>
        </div>
        <div className="spacer" />
        <button
          className="add-mark"
          aria-label="메모 추가"
          onClick={() => editMark()}
          title="메모 추가 (B)"
        >
          <StickyNotePlus size={14} />
          메모 추가
        </button>
        <span className="divider" />
        <span className="zoom-value">{Number(zoom.toFixed(1))}×</span>
        <Icon
          label="축소"
          icon={ZoomOut}
          disabled={zoom <= 1}
          action={() => scale(zoom / 1.6)}
          size={15}
        />
        <input
          className="zoom"
          type="range"
          min="0"
          max="100"
          step="1"
          value={maxZoom > 1 ? (Math.log(zoom) / Math.log(maxZoom)) * 100 : 0}
          onChange={(e) => scale(Math.pow(maxZoom, +e.target.value / 100))}
          aria-label="타임라인 확대 비율"
          style={
            {
              '--range': (maxZoom > 1 ? (Math.log(zoom) / Math.log(maxZoom)) * 100 : 0) + '%',
            } as CSSProperties
          }
        />
        <Icon
          label="확대"
          icon={ZoomIn}
          disabled={zoom >= maxZoom}
          action={() => scale(zoom * 1.6)}
          size={15}
        />
        <Icon
          label="전체 구간 맞춤"
          icon={Maximize2}
          action={() => scale(1)}
          size={14}
          className="fit"
        />
      </div>
      <div
        ref={lanes}
        className={'lanes' + (moving ? ' moving' : '')}
        style={bg}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={release}
        onPointerCancel={release}
        onLostPointerCapture={release}
        onPointerLeave={() => setHover(null)}
        onWheel={(e) => {
          if (e.shiftKey && zoom > 1)
            setOrigin(clamp(start + ((e.deltaY + e.deltaX) * span) / width, 0, duration - span))
        }}
      >
        {hover !== null && !moving && (
          <div className="peek-area">
            <Preview
              fight={fight}
              seconds={seconds}
              sample={sampleAt(data.points, hover)}
              tackle={typeof hoverTarget === 'object' ? hoverTarget?.events : undefined}
              capacitor={showCapacitor && !compact ? sampleAt(capacitor.points, hover) : undefined}
              time={hover}
              left={pos(hover, axis)}
              video={!playing && !recording}
            />
          </div>
        )}
        <div className="axis" ref={base} aria-hidden>
          {fight.replay !== null && (
            <div className="buffer" style={{ width: pos(Math.max(fight.replay, start), axis) }} />
          )}
          {a !== null && (
            <div
              className="loop-mark"
              style={{ left: pos(a, axis), width: (((b ?? a) - a) / span) * 100 + '%' }}
            />
          )}
          <Ticks axis={axis} />
          {time >= start && time <= start + span && (
            <div className="playhead" style={{ left: pos(time, axis) }} />
          )}
          {hover !== null && <div className="hover-line" style={{ left: pos(hover, axis) }} />}
        </div>
        <Lane label={<time className="tick-time">{stamp(time, true)}</time>} className="ruler">
          {detail.bookmarks.map((m) => (
            <button
              key={m.id}
              className="marker book"
              aria-label={'메모 ' + stamp(m.ms)}
              style={{ left: pos(m.ms, axis) }}
              onClick={() => {
                setHover(null)
                selectMark(m)
              }}
              onDoubleClick={() => editMark(m)}
              title={stamp(m.ms, true) + ' · ' + memoLabel(m) + ' · 더블클릭으로 편집'}
            >
              {m.drawing.length ? <PenTool size={15} /> : <StickyNote size={14} />}
            </button>
          ))}
        </Lane>
        {visible.map((track) => {
          const next = upperBound(track, time, (s) => s.start_ms)
          const current = track[next - 1]
          return (
            <VoiceTrack
              key={track[0].user_id}
              track={track}
              axis={axis}
              jump={jump}
              next={next}
              activeId={current?.end_ms > time ? current.id : undefined}
            />
          )
        })}
        {tracks.length > 4 && (
          <Lane
            label={
              <button className="text-action" onClick={() => setExpanded(!expanded)}>
                {expanded ? <Minus size={13} /> : <Plus size={13} />}
                {expanded ? '접기' : tracks.length - 4 + '명 더 보기'}
              </button>
            }
          >
            <span />
          </Lane>
        )}
        {attempts.length > 0 && <WarpTrack groups={groups} jump={jump} />}
        {showCapacitor && <CapacitorTrack data={capacitor} axis={axis} time={time} />}
        <Lane
          className="dealt damage"
          label={
            <>
              <ArrowUpRight size={15} />
              가한 DPS<b>{dps(sample.dealt)}</b>
            </>
          }
        >
          <Graph metric="dealt" {...data} axis={axis} />
        </Lane>
        <Lane
          className="taken damage"
          label={
            <>
              <ArrowDownLeft size={15} />
              받은 DPS<b>{dps(sample.taken)}</b>
            </>
          }
        >
          <Graph metric="taken" {...data} axis={axis} />
        </Lane>
      </div>
      {zoom > 1 && (
        <div className="pan">
          <input
            type="range"
            min={0}
            max={Math.ceil(duration - span)}
            value={Math.round(start)}
            onChange={(e) => setOrigin(+e.target.value)}
            aria-label="타임라인 좌우 이동"
            style={{ '--thumb': (span * 100) / duration + '%' } as CSSProperties}
          />
        </div>
      )}
    </section>
  )
}
