import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import {
  attemptDirections,
  combatLog,
  energyDetails,
  filterKeys,
  filterLog,
  groupAttempts,
  iconFor,
  logFilters,
  logPosition,
} from '../src/combatLog.ts'
import items from '../src/eveItems.json' with { type: 'json' }
import { filterEvents } from '../src/model.ts'
import { sampleAt, series } from '../src/analysis.ts'

const hit = {
  ms: 1050,
  observer: 'Me',
  kind: 'dealt',
  source: 'Me',
  target: 'Pilot',
  module: 'Warrior II',
  amount: 12,
  text: '12 to Pilot - Warrior II - Hits',
}
const warp = {
  ...hit,
  kind: 'warp',
  module: null,
  amount: null,
  text: 'Warp disruption attempt from you to Pilot',
}
const energy = {
  ...warp,
  kind: 'energy',
  text: '55 GJ energy neutralized Pilot - Small Energy Neutralizer II',
}

test('the local icon set contains exactly the filter and item images', () => {
  const icons = [
    ...Object.values(items.icons),
    ...Object.values(logFilters).map((filter) => filter.icon),
    logFilters.energy.nosferatuIcon,
  ]
  const files = readdirSync(new URL('../public/assets/eve/', import.meta.url))
  const expected = new Set(icons.map((id) => id + '.png'))
  expected.add('2486-render.jpg')
  assert.deepEqual(new Set(files), expected)
})

test('filter icons use Tech I while event icons follow the recorded equipment', () => {
  assert.deepEqual(Object.fromEntries(filterKeys.map((key) => [key, logFilters[key].icon])), {
    gunHit: 458,
    gunMiss: 458,
    droneHit: 2486,
    droneMiss: 2486,
    warp: 3242,
    scramble: 447,
    energy: 533,
  })
  const rows = combatLog([
    { ...hit, module: 'Heavy Pulse Laser I' },
    { ...hit, module: 'Heavy Pulse Laser II' },
    { ...hit, module: 'Warrior I' },
    { ...hit, module: 'Warrior II' },
  ])
  assert.deepEqual(rows.map(iconFor), [458, 3520, 2486, 2488])
})

test('Capacitor Warfare uses the Tech I neutralizer icon and keeps Nosferatu events distinct', () => {
  assert.equal(logFilters.energy.icon, 533)
  const rows = combatLog([
    { ...energy, module: 'Small Energy Neutralizer I' },
    { ...energy, module: 'Small Energy Neutralizer II' },
    { ...energy, text: '+20 GJ energy drained from Pilot' },
  ])
  assert.deepEqual(rows.map(iconFor), [533, 533, 530])
})

test('keeps every warp attempt and distinguishes energy neutralization from draining', () => {
  const scramble = { ...warp, kind: 'scramble', text: 'Warp scramble attempt from you to Pilot' }
  const drain = { ...energy, text: '+20 GJ energy drained from Pilot' }
  const rows = [warp, warp, scramble, energy, drain, { ...warp, kind: 'support' }]
  assert.deepEqual(
    combatLog(rows).map((r) => r.filter),
    ['warp', 'warp', 'scramble', 'energy', 'energy'],
  )
  assert.deepEqual(
    combatLog(rows).map((r) => r.event),
    [warp, warp, scramble, energy, drain],
  )
  assert.deepEqual(energyDetails(energy), { label: 'Energy Neutralizer', value: '55 GJ' })
  assert.deepEqual(energyDetails(drain), { label: 'Energy Nosferatu', value: '+20 GJ' })
  for (const amount of ['-1,250', '-0', '-10']) {
    const outgoing = { ...energy, text: amount + ' GJ energy drained to Pilot' }
    assert.deepEqual(energyDetails(outgoing), { label: 'Energy Nosferatu', value: amount + ' GJ' })
  }
})

test('warp markers keep all times, including overlaps and the ends of the visible range', () => {
  const rows = [0, 100, 100, 105, 300, 498, 500, 501].map((ms) => ({ ...warp, ms }))
  const groups = groupAttempts(rows, { start: 100, span: 400, width: 200 })
  assert.deepEqual(
    groups.map((g) => g.events.map((e) => e.ms)),
    [[100, 100, 105], [300], [498, 500]],
  )
  assert.deepEqual(
    groups.map((g) => g.x),
    [13, 100, 187],
  )
  assert.equal(groupAttempts(rows, { start: 100, span: 15, width: 200 }).length, 2)
  assert.deepEqual(groupAttempts(rows, { start: 110, span: 100, width: 200 }), [])
})

test('Tackle shows both directions in a group, relative to the observer after filtering', () => {
  const received = {
    ...warp,
    kind: 'scramble',
    source: 'Pilot',
    target: 'Me',
    text: 'Warp scramble attempt from Pilot to you!',
  }
  const outgoing = { outgoing: true, incoming: false }
  const incoming = { outgoing: false, incoming: true }
  assert.deepEqual(attemptDirections(filterEvents([warp], 'Pilot')), outgoing)
  assert.deepEqual(attemptDirections(filterEvents([received], 'Pilot')), incoming)
  for (const rows of [
    [warp, received],
    [received, warp],
  ]) {
    const [group] = groupAttempts(rows, { start: 0, span: 4000, width: 400 })
    assert.equal(group.primary, received)
    assert.deepEqual(attemptDirections(group.events), { outgoing: true, incoming: true })
  }
  assert.deepEqual(attemptDirections([{ ...warp, observer: null, source: null }]), outgoing)
  assert.deepEqual(attemptDirections([{ ...received, observer: null, target: null }]), incoming)
  assert.deepEqual(
    attemptDirections([
      { ...warp, source: 'Other', text: 'Warp disruption attempt from Other to Pilot' },
      { ...warp, observer: null, source: null, target: null, text: '' },
    ]),
    { outgoing: false, incoming: false },
  )
})

test('Tackle prioritizes the first overlapping Warp Scrambler in either log order', () => {
  const axis = { start: 0, span: 10000, width: 100 }
  const disruptor = { ...warp, ms: 3000 }
  const scrambler = { ...warp, ms: 3000, kind: 'scramble' }
  for (const rows of [
    [disruptor, scrambler],
    [scrambler, disruptor],
  ]) {
    const [group] = groupAttempts(rows, axis)
    assert.equal(group.primary, scrambler)
    assert.deepEqual(group.events, rows)
  }
  const later = { ...scrambler, ms: 5000 }
  const rows = [disruptor, later, { ...warp, ms: 6000 }]
  const groups = groupAttempts(rows, axis)
  assert.equal(groups.length, 1)
  assert.equal(groups[0].primary, later)
  assert.equal(groups[0].x, 50)
  assert.deepEqual(groups[0].events, rows)
  assert.deepEqual(
    groupAttempts(rows, { ...axis, width: 500 }).map((g) => g.primary),
    rows,
  )
})

test('Capacitor Warfare nets outgoing and incoming amounts with Nosferatu recovery across the DPS window', () => {
  const rows = [
    { ...energy, ms: 1000, text: '55 GJ energy neutralized Pilot' },
    { ...energy, ms: 2000, text: '60 GJ energy neutralized by Pilot' },
    { ...energy, ms: 3000, text: '+40 GJ energy drained from Pilot' },
    { ...energy, ms: 4000, text: '-10 GJ energy drained to Pilot' },
    { ...energy, ms: 5000, text: '+50 GJ energy drained from Pilot' },
    { ...energy, ms: 5000, text: 'missing quantity' },
    { ...hit, ms: 5000, amount: 7500 },
  ]
  const { points, peak } = series(rows, 5, 'capacitor')
  assert.equal(peak, 16)
  assert.deepEqual(sampleAt(points, 1999), { ms: 1000, dealt: 11, taken: 0 })
  assert.deepEqual(sampleAt(points, 2000), { ms: 2000, dealt: 0, taken: 1 })
  assert.deepEqual(sampleAt(points, 3000), { ms: 3000, dealt: 7, taken: 0 })
  assert.deepEqual(sampleAt(points, 4000), { ms: 4000, dealt: 5, taken: 0 })
  assert.deepEqual(sampleAt(points, 5000), { ms: 5000, dealt: 15, taken: 0 })
  assert.deepEqual(sampleAt(points, 6000), { ms: 6000, dealt: 4, taken: 0 })
  assert.deepEqual(sampleAt(points, 7000), { ms: 7000, dealt: 16, taken: 0 })
  assert.deepEqual(sampleAt(points, 10000), { ms: 10000, dealt: 0, taken: 0 })
  assert.ok(points.every((point) => !point.taken || !point.dealt))
  assert.deepEqual(sampleAt(series(rows, 5).points, 5000), { ms: 5000, dealt: 1500, taken: 0 })
})

test('Capacitor Warfare keeps repeated ticks and signed, comma-separated amounts at every window size', () => {
  const loss = { ...energy, text: '-1,200 GJ energy neutralized by Pilot' }
  const recovery = { ...energy, text: '+600 GJ energy drained from Pilot' }
  for (const seconds of [1, 5, 10, 30]) {
    const { points } = series([loss, recovery, loss], seconds, 'capacitor')
    assert.equal(sampleAt(points, energy.ms).taken, 1800 / seconds)
    assert.equal(sampleAt(points, energy.ms + seconds * 1000).taken, 0)
    const balanced = series([loss, recovery, recovery], seconds, 'capacitor')
    assert.deepEqual(sampleAt(balanced.points, energy.ms), { ms: energy.ms, dealt: 0, taken: 0 })
  }
})

test('filters separate weapon and drone hits and misses, keeping missiles under Gun', () => {
  const gun = { ...hit, module: 'Heavy Pulse Laser II', target: 'Warrior II' }
  const missile = { ...hit, module: 'Caldari Navy Nova Heavy Missile', kind: 'taken' }
  const rows = combatLog([
    gun,
    { ...gun, kind: 'miss' },
    missile,
    { ...missile, kind: 'miss' },
    hit,
    { ...hit, kind: 'miss' },
    { ...hit, kind: 'taken', module: 'Imperial Navy Infiltrator' },
    { ...hit, module: "'Integrated' Berserker" },
    { ...hit, module: 'Heavy Mutated Drone' },
    warp,
    energy,
  ])
  assert.deepEqual(
    rows.map((r) => r.filter),
    [
      'gunHit',
      'gunMiss',
      'gunHit',
      'gunMiss',
      'droneHit',
      'droneMiss',
      'droneHit',
      'droneHit',
      'droneHit',
      'warp',
      'energy',
    ],
  )
  assert.deepEqual(filterLog(rows, filterKeys), rows)
  assert.deepEqual(filterLog(rows, []), [])
  assert.deepEqual(filterLog(rows, ['droneMiss', 'gunHit']), [rows[0], rows[2], rows[5]])
  assert.deepEqual(filterLog(rows, ['scramble']), [])
  assert.equal(iconFor(rows[2]), 27453)
  assert.equal(iconFor(rows[4]), 2488)
  assert.equal(iconFor(rows[7]), 2488)
  assert.equal(iconFor(rows[9]), 3242)
})

test('combines attacks by observer, direction, weapon and contact within a tick', () => {
  const attacks = [
    hit,
    warp,
    { ...hit, target: 'Other' },
    { ...hit, observer: 'Alt' },
    { ...hit, module: 'Other' },
    { ...hit, kind: 'miss', amount: null },
    hit,
    { ...warp, ms: 2050 },
    { ...hit, ms: 2050 },
  ]
  const rows = combatLog(attacks)
  assert.equal(rows.length, attacks.length - 1)
  assert.deepEqual(rows[0].lines, [hit.text, hit.text])
  assert.equal(rows[0].amount, 24)
  assert.equal(rows.at(-1).amount, 12)
  assert.equal(hit.amount, 12)
  assert.equal(combatLog(filterEvents(attacks, 'Other')).length, 1)
})

test('the nearest timestamp wins, earlier on ties, including before and after the log', () => {
  const rows = combatLog([hit, warp, { ...energy, ms: 2050 }, { ...hit, ms: 3100 }])
  assert.deepEqual(logPosition(rows, 0), { current: 0, next: 0, previous: -1 })
  assert.deepEqual(logPosition(rows, 1050), { current: 0, next: 2, previous: -1 })
  assert.deepEqual(logPosition(rows, 1550), { current: 0, next: 2, previous: 1 })
  assert.deepEqual(logPosition(rows, 1551), { current: 2, next: 2, previous: 1 })
  assert.deepEqual(logPosition(rows, 2050), { current: 2, next: 3, previous: 1 })
  assert.deepEqual(logPosition(rows, 3100), { current: 3, next: 4, previous: 2 })
  assert.deepEqual(logPosition(rows, 8100), { current: 3, next: 4, previous: 3 })
  assert.deepEqual(logPosition([], 0), { current: -1, next: 0, previous: -1 })
})

test('simultaneous records stay anchored together on both sides of a seek', () => {
  const rows = combatLog([hit, { ...warp, ms: 4000 }, { ...energy, ms: 4000 }, { ...hit, ms: 9000 }])
  for (const ms of [2600, 3999, 4000, 4001, 6500]) assert.equal(logPosition(rows, ms).current, 1)
  assert.deepEqual(logPosition(rows, 4000), { current: 1, next: 3, previous: 0 })
})
