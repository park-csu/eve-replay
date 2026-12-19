import test from 'node:test'
import assert from 'node:assert/strict'
import { filterEvents, frameStep, groupTracks, memoLabel, speakerColor, stamp } from '../src/model.ts'
import { frameRect } from '../src/drawing.ts'

test('memos without text share one label', () => {
  assert.equal(memoLabel({ note: '', drawing: [] }), '빈 메모')
  assert.equal(memoLabel({ note: '  ', drawing: [{ tool: 'pen' }] }), '빈 메모')
  assert.equal(memoLabel({ note: '이탈' }), '이탈')
})

test('memo coordinates follow the video when letterboxed, cropped or resized', () => {
  const player = { left: 50, top: 80, width: 960, height: 540 }
  assert.deepEqual(frameRect(player, 1200, false), { left: 98, top: 80, scale: 0.45 })
  assert.deepEqual(frameRect(player, 1200, true), { left: 50, top: 50, scale: 0.5 })
  assert.deepEqual(frameRect({ ...player, width: 480, height: 270 }, 1080, false), {
    left: 50,
    top: 80,
    scale: 0.25,
  })
})

test('same tick preserves every logged row', () => {
  const rows = Array.from({ length: 5 }, (_, id) => ({ ms: 1000, kind: 'dealt', target: 'Pilot', id }))
  assert.equal(filterEvents(rows, 'Pilot').length, 5)
  assert.equal(filterEvents(rows, 'Other').length, 0)
})
test('one-frame offsets stay on the FPS grid', () => {
  let ms = 0
  for (let i = 0; i < 1800; i++) ms = frameStep(ms, 1, 30)
  assert.equal(ms, 60000)
  assert.equal(frameStep(ms, -1, 30), 59967)
  assert.equal(stamp(ms, true), '01:00.000')
  assert.equal(stamp(3600021, true), '01:00:00.021')
})
test('stable speaker colors and simultaneous tracks by ID', () => {
  const list = groupTracks([
    { user_id: '55555', nickname: 'old' },
    { user_id: '66666', nickname: 'other' },
    { user_id: '55555', nickname: 'new' },
  ])
  assert.equal(list.length, 2)
  assert.equal(list[0].length, 2)
  assert.notEqual(speakerColor('11111111'), speakerColor('22222222'))
  assert.equal(speakerColor(list[0][0].user_id), speakerColor(list[0][1].user_id))
})

import { sampleAt, series, totals } from '../src/analysis.ts'

test('identical drone hits count individually in both the sum and the graph', () => {
  const drones = Array.from({ length: 5 }, () => ({
    ms: 0,
    kind: 'dealt',
    module: 'Warrior II',
    amount: 12,
  }))
  assert.deepEqual(totals(drones), { dealt: 60, taken: 0 })
  const { points } = series(drones, 1)
  assert.equal(sampleAt(points, 0).dealt, 60)
  assert.equal(sampleAt(points, 999).dealt, 60)
  assert.equal(sampleAt(points, 1000).dealt, 0)
})
test('rolling graph windows are (t - N, t] in both directions', () => {
  const gun = { kind: 'dealt', ms: 2500, amount: 53 }
  const { points, peak } = series(
    [gun, gun, { kind: 'miss', ms: 3500 }, { ms: 4200, kind: 'taken', amount: 200 }],
    5,
  )
  assert.equal(peak, 40)
  assert.equal(sampleAt(points, 2499).dealt, 0)
  assert.deepEqual(sampleAt(points, 2500), { ms: 2500, dealt: 21.2, taken: 0 })
  assert.deepEqual(sampleAt(points, 7499), { ms: 4200, dealt: 21.2, taken: 40 })
  assert.deepEqual(sampleAt(points, 7500), { ms: 7500, dealt: 0, taken: 40 })
  assert.equal(sampleAt(points, 9200).taken, 0)
  assert.equal(sampleAt(series([], 1).points, 1000).dealt, 0)
})
