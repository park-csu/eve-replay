import { upperBound, type Combat } from './model.ts'
import { energyChange } from './combatLog.ts'

export function totals(rows: Combat[]) {
  const result = { dealt: 0, taken: 0 }
  for (const e of rows) if (e.kind === 'dealt' || e.kind === 'taken') result[e.kind] += e.amount ?? 0
  return result
}
export interface Sample {
  ms: number
  dealt: number
  taken: number
}
const zero: Sample = { ms: 0, dealt: 0, taken: 0 }
export function series(rows: Combat[], seconds: number, metric: 'damage' | 'capacitor' = 'damage') {
  // Each line enters the sliding window at its timestamp and leaves N seconds
  // later. Identical damage lines at the same tick all count.
  const deltas = new Map<number, Sample>()
  for (const e of rows) {
    const change =
      metric === 'capacitor'
        ? energyChange(e)
        : e.kind === 'dealt' || e.kind === 'taken'
          ? { kind: e.kind, amount: e.amount ?? 0 }
          : undefined
    if (!change) continue
    for (const sign of [1, -1]) {
      const ms = e.ms + (sign === 1 ? 0 : seconds * 1000)
      const point = deltas.get(ms) ?? { ...zero, ms }
      point[change.kind] += sign * change.amount
      deltas.set(ms, point)
    }
  }
  let dealt = 0,
    taken = 0,
    peak = 0
  const points: Sample[] = [zero]
  for (const d of [...deltas.values()].sort((a, b) => a.ms - b.ms)) {
    dealt += d.dealt
    taken += d.taken
    // Capacitor Warfare is one net rate. Nosferatu recovery is already negative in taken.
    const net = dealt - taken
    const outgoing = metric === 'capacitor' ? Math.max(0, net) : dealt
    const incoming = metric === 'capacitor' ? Math.max(0, -net) : taken
    peak = Math.max(peak, outgoing, incoming)
    points.push({ ms: d.ms, dealt: outgoing / seconds, taken: incoming / seconds })
  }
  return { points, peak: Math.max(1, peak / seconds) }
}
export function sampleAt(points: Sample[], ms: number) {
  return points[upperBound(points, ms, (p) => p.ms) - 1] ?? zero
}
const formatter = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 })
export const dps = (n: number) => formatter.format(n)
