import items from './eveItems.json' with { type: 'json' }
import { clamp, upperBound, type Combat } from './model.ts'
import type { Axis } from './Graph'

// Combat and hybrid drone names use groups 100 and 5239 in the EVE Static Data Export.
const drones = new Set(items.drones)
const modules = new Map(Object.entries(items.icons))

// Filters use Tech I icons. Event rows retain their own fallback for unlisted equipment.
const gunIcons = {
  icon: items.icons['Heavy Pulse Laser I'],
  eventIcon: items.icons['Heavy Pulse Laser II'],
}
const droneIcons = { icon: items.icons['Warrior I'], eventIcon: items.icons['Warrior II'] }

export const logFilters = {
  gunHit: { label: 'Gun Hit', ...gunIcons },
  gunMiss: { label: 'Gun Miss', ...gunIcons },
  droneHit: { label: 'Drone Hit', ...droneIcons },
  droneMiss: { label: 'Drone Miss', ...droneIcons },
  warp: { label: 'Warp Disruptor', icon: 3242 },
  scramble: { label: 'Warp Scrambler', icon: 447 },
  energy: {
    label: 'Capacitor Warfare',
    icon: items.icons['Small Energy Neutralizer I'],
    nosferatuIcon: 530,
  },
}
export type LogFilter = keyof typeof logFilters
export const filterKeys = Object.keys(logFilters) as LogFilter[]
export const timelineFilters: LogFilter[] = ['warp', 'scramble', 'energy']

export type WarpAttempt = Combat & { kind: 'warp' | 'scramble' }
export const isWarpAttempt = (e: Combat): e is WarpAttempt => e.kind === 'warp' || e.kind === 'scramble'

// Direction belongs to the recording pilot, even when the Pilot filter selects the opponent.
export function attemptDirections(events: WarpAttempt[]) {
  let outgoing = false
  let incoming = false
  for (const { observer, source, target, text } of events) {
    if (observer) {
      outgoing ||= source === observer && target !== observer
      incoming ||= target === observer && source !== observer
    } else {
      // A partial log can lack the Listener header. Only trust an explicit "you".
      outgoing ||= /^Warp (?:disruption|scramble) attempt from you to /i.test(text)
      incoming ||= / to you[.!]?$/i.test(text)
    }
    if (outgoing && incoming) break
  }
  return { outgoing, incoming }
}

export interface AttemptGroup {
  x: number
  primary: WarpAttempt
  events: WarpAttempt[]
}

export function groupAttempts(events: WarpAttempt[], { start, span, width }: Axis) {
  const groups: AttemptGroup[] = []
  const margin = Math.min(13, width / 2)
  for (const e of events) {
    if (e.ms < start || e.ms > start + span) continue
    const x = clamp(((e.ms - start) / span) * width, margin, width - margin)
    const last = groups.at(-1)
    if (last && x - last.x < 26) {
      last.events.push(e)
      // A scrambler owns the marker position and seek target. Keep the list chronological.
      if (e.kind === 'scramble' && last.primary.kind === 'warp') {
        last.primary = e
        last.x = x
      }
    } else groups.push({ x, primary: e, events: [e] })
  }
  return groups
}

export function participants(e: Combat) {
  const name = (pilot: string | null, ship: string | null) =>
    pilot && pilot === e.observer ? 'You' : pilot || ship || '–'
  return name(e.source, e.source_ship) + ' → ' + name(e.target, e.target_ship)
}

function category(e: Combat): LogFilter | undefined {
  if (e.kind === 'warp' || e.kind === 'scramble' || e.kind === 'energy') return e.kind
  if (e.kind !== 'dealt' && e.kind !== 'taken' && e.kind !== 'miss') return
  // Use the weapon, never the victim's name or ship, to detect a drone.
  if (e.module && drones.has(e.module)) return e.kind === 'miss' ? 'droneMiss' : 'droneHit'
  return e.kind === 'miss' ? 'gunMiss' : 'gunHit'
}

const energyPattern = /^([+-]?[\d,]+(?:\.\d+)?) GJ energy (neutralized|drained)\b(?: (by|from|to)\b)?/i

// Energy amounts are not damage. Preserve the original sign, including "-0 GJ".
export function energyDetails(e: Combat) {
  const match = e.text.match(energyPattern)
  if (!match) return { label: logFilters.energy.label, value: undefined }
  return {
    label: match[2].toLowerCase() === 'drained' ? 'Energy Nosferatu' : 'Energy Neutralizer',
    value: match[1] + ' GJ',
  }
}

export function energyChange(e: Combat): { kind: 'dealt' | 'taken'; amount: number } | undefined {
  if (e.kind !== 'energy') return
  const match = e.text.match(energyPattern)
  if (!match) return
  const value = Number(match[1].replaceAll(',', ''))
  if (!Number.isFinite(value)) return
  const direction = match[3]?.toLowerCase()
  const amount = Math.abs(value)
  if (match[2].toLowerCase() === 'drained') {
    // Nosferatu gains compensate losses on the observer's capacitor.
    const gained = direction === 'from' || (direction !== 'to' && value > 0)
    return { kind: 'taken', amount: gained ? -amount : amount }
  }
  const incoming =
    direction === 'by' || direction === 'from' || value < 0 || (e.observer && e.target === e.observer)
  return { kind: incoming ? 'taken' : 'dealt', amount }
}

export interface LogEntry {
  event: Combat
  filter: LogFilter
  lines: string[]
  amount: number | null
}

// The API returns rows ordered by video time, then ID. Combine volleys only
// within a single tick and keep every EWAR attempt as its own entry.
export function combatLog(events: Combat[]) {
  const entries: LogEntry[] = []
  const tick = new Map<string, LogEntry>()
  for (const event of events) {
    const filter = category(event)
    if (!filter) continue
    const { kind, ms, amount, text } = event
    if (ms !== entries.at(-1)?.event.ms) tick.clear()
    if (kind !== 'dealt' && kind !== 'taken' && kind !== 'miss') {
      entries.push({ event, filter, amount, lines: [text] })
      continue
    }
    const key = JSON.stringify([
      kind,
      event.observer,
      event.source,
      event.source_ship,
      event.target,
      event.target_ship,
      event.module,
    ])
    const group = tick.get(key)
    if (group) {
      group.lines.push(text)
      if (amount !== null) group.amount = (group.amount ?? 0) + amount
    } else {
      const entry = { event, filter, amount, lines: [text] }
      tick.set(key, entry)
      entries.push(entry)
    }
  }
  return entries
}

export function iconFor({ event, filter }: LogEntry) {
  const name = event.module || ''
  const item = modules.get(name)
  if (item) return item
  if (filter === 'energy' && /energy drained/i.test(event.text)) return logFilters.energy.nosferatuIcon
  const group = logFilters[filter]
  return 'eventIcon' in group ? group.eventIcon : group.icon
}

export function filterLog(entries: LogEntry[], selected: LogFilter[]) {
  return entries.filter((entry) => selected.includes(entry.filter))
}

const at = (entry: LogEntry) => entry.event.ms

export function logPosition(entries: LogEntry[], time: number) {
  const next = upperBound(entries, time, at)
  const before = entries[next - 1]?.event.ms
  const after = entries[next]?.event.ms
  // A tie favors the earlier tick. Anchor the whole group at its first row
  // so the list stays still when playback crosses a multi-event timestamp.
  const closest =
    before === undefined || (after !== undefined && after - time < time - before) ? after : before
  const current = closest === undefined ? -1 : upperBound(entries, closest - 1, at)
  const previous = before === time ? current - 1 : next - 1
  return { current, next, previous }
}
