export interface Fight {
  id: number
  filename: string
  media_key: string
  duration: number
  replay: number | null
  verified: boolean
  fps: number
  width: number
  height: number
  tracks: number
  codec: string
  start: number
  end: number
  method: string
  trigger: number | null
  wait: number | null
  favorite: boolean
  note: string
  offset: number
  dealt: number
  taken: number
  event_count: number
  first_ms: number | null
  last_ms: number | null
  system: string | null
  speech_count: number
  bookmark_count: number
  gaps: [number, number][]
  pilots: string[]
  characters: string[]
}
export type Kind =
  'dealt' | 'taken' | 'miss' | 'warp' | 'scramble' | 'energy' | 'support' | 'bonus' | 'jam' | 'other'
export interface Combat {
  id: number
  ms: number
  utc: number
  observer: string | null
  kind: Kind
  text: string
  source: string | null
  target: string | null
  source_ship: string | null
  target_ship: string | null
  module: string | null
  amount: number | null
  hit: string | null
  system: string | null
}
export interface Speech {
  id: number
  user_id: string
  nickname: string
  channel: string
  self: number
  start_ms: number
  end_ms: number
  start_utc: number
  end_utc: number
}
export interface Bookmark {
  id: number
  ms: number
  note: string
}
export interface Detail {
  events: Combat[]
  speech: Speech[]
  bookmarks: Bookmark[]
}
export interface Status {
  plugin: {
    connected: boolean
    ready: boolean
    error: string | null
    channel: string | null
    allowed: string[]
    count: number
    event_count: number
  }
  revision: number
  recording: boolean
  activity: string | null
  errors: string[]
  tail: string | null
  tail_error: string | null
  scan: number | null
  clock_notice: boolean
}
export type Loop = [number | null, number | null]
export type Jump = (ms: number) => void
export const clamp = (n: number, min: number, max: number) => Math.min(Math.max(n, min), max)
export const pad = (n: number) => String(n).padStart(2, '0')
export const number = (n: number) => n.toLocaleString('en-US')
export const title = (fight: Fight) => fight.system || 'Fight ' + pad(fight.id)
export function stamp(value: number, precise = false) {
  const ms = Math.max(0, Math.round(value)),
    s = Math.floor(ms / 1000)
  return (
    (s >= 3600 ? pad(Math.floor(s / 3600)) + ':' : '') +
    pad(Math.floor(s / 60) % 60) +
    ':' +
    pad(s % 60) +
    (precise ? '.' + String(ms % 1000).padStart(3, '0') : '')
  )
}
export function local(utc: number) {
  const d = new Date(utc + 9 * 3600000)
  return {
    date: [d.getUTCFullYear(), pad(d.getUTCMonth() + 1), pad(d.getUTCDate())].join('.'),
    time: [pad(d.getUTCHours()), pad(d.getUTCMinutes()), pad(d.getUTCSeconds())].join(':'),
  }
}
export function utcAt(fight: Fight, ms: number) {
  let utc = fight.start + ms
  for (const [lo, hi] of fight.gaps) if (utc >= lo) utc += hi - lo
  return utc
}
export function upperBound<T>(rows: T[], ms: number, at: (row: T) => number) {
  let lo = 0,
    hi = rows.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (at(rows[mid]) <= ms) lo = mid + 1
    else hi = mid
  }
  return lo
}
export const colors = [
  '#55dfee',
  '#efa857',
  '#b5a6ff',
  '#f984a7',
  '#88d7bb',
  '#8cbeff',
  '#ff9d7e',
  '#b5d584',
]
export function speakerColor(id: string) {
  let hash = 2166136261
  for (const ch of id) hash = Math.imul(hash ^ ch.charCodeAt(0), 16777619)
  return colors[((hash ^ (hash >>> 16)) >>> 0) % colors.length]
}
export function groupTracks(speech: Speech[]) {
  const tracks = new Map<string, Speech[]>()
  for (const s of speech) {
    if (!tracks.has(s.user_id)) tracks.set(s.user_id, [])
    tracks.get(s.user_id)!.push(s)
  }
  return [...tracks.values()]
}
export function frameStep(ms: number, delta: number, fps: number) {
  return Math.round(((Math.round((ms * fps) / 1000) + delta) * 1000) / fps)
}
export function filterEvents(events: Combat[], pilot: string) {
  return pilot
    ? events.filter((e) => e.source === pilot || e.target === pilot || e.observer === pilot)
    : events
}
export function media(fight: Fight, file: string) {
  return '/api/fights/' + fight.id + '/media/' + file + '?v=' + fight.media_key
}
// Paused, detached video elements can still hold a browser's HTTP/1.1 slots.
export function releaseMedia(element: HTMLMediaElement) {
  element.pause()
  element.removeAttribute('src')
  element.load()
}
export async function api<T>(endpoint: string, method = 'GET', payload?: unknown): Promise<T> {
  const r = await fetch('/api/' + endpoint, {
    method,
    headers: { 'X-Eve-Replay': '1', 'Content-Type': 'application/json' },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  })
  if (!r.ok) throw new Error((await r.json().catch(() => null))?.error || '요청 실패 (' + r.status + ')')
  return r.json()
}
