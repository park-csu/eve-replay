// Read-only: exercise the real application with existing recordings.
import { chromium, firefox } from 'playwright'
import assert from 'node:assert/strict'
import { existsSync, globSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dps, sampleAt, series, totals } from '../../src/analysis.ts'
import {
  attemptDirections,
  combatLog,
  filterKeys,
  filterLog,
  logFilters,
  timelineFilters,
} from '../../src/combatLog.ts'
import { filterEvents, number } from '../../src/model.ts'

const base = process.env.EVE_URL || 'http://127.0.0.1:8794/'
const name = process.argv[2] ?? 'chromium'
const chrome =
  process.env.CHROMIUM_PATH ??
  (existsSync('/usr/bin/chromium-browser') ? '/usr/bin/chromium-browser' : undefined)
const firefoxPath =
  process.env.FIREFOX_PATH ??
  (existsSync(firefox.executablePath())
    ? undefined
    : globSync(homedir() + '/.cache/ms-playwright/firefox-*/firefox/firefox')
        .sort()
        .at(-1))
const browser = await (name === 'firefox' ? firefox : chromium).launch(
  name === 'firefox'
    ? { executablePath: firefoxPath }
    : { executablePath: chrome, args: ['--disable-gpu', '--mute-audio'] },
)
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
page.setDefaultTimeout(18000)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('response', (r) => {
  if (r.status() >= 400) errors.push(r.status() + ' ' + new URL(r.url()).pathname)
})
const el = (s) => page.locator(s)
const video = el('.screen video')
const choose = (s, value) => page.getByLabel(s, { exact: true }).selectOption(value)
const button = (name) => page.getByRole('button', { name, exact: true })
const filterPopup = page.getByRole('dialog', { name: '이벤트 필터' })
const timelinePopup = page.getByRole('dialog', { name: '타임라인 필터' })
const get = async (path) => {
  const r = await page.request.get(new URL('/api/' + path, base).href)
  assert.ok(r.ok(), path)
  return r.json()
}
const waitSeek = async (target) =>
  page.waitForFunction((t) => {
    const v = document.querySelector('.screen video')
    return v && v.readyState >= 2 && !v.seeking && Math.abs(v.currentTime - t) < 0.08
  }, target)
const waitFraction = (fraction, seconds, width) =>
  page.waitForFunction(
    ([fraction, seconds, width]) => {
      const v = document.querySelector('.screen video')
      const shown = Number(document.querySelector('.scrubber input').value) / 1000
      return (
        v.readyState >= 2 &&
        !v.seeking &&
        Math.abs(v.currentTime - shown) < 0.08 &&
        Math.abs(shown - fraction * seconds) < (seconds * 1.5) / width + 0.002
      )
    },
    [fraction, seconds, width],
  )
const position = () => video.evaluate((v) => v.currentTime)
const graphBox = () => el('.damage.dealt .lane-track').boundingBox()
async function slide(fraction) {
  const { x, y, width, height } = await graphBox()
  await page.mouse.click(x + width * fraction, y + height / 2)
}
async function ready(fid) {
  await page.waitForFunction((id) => {
    const v = document.querySelector('.screen video')
    return v?.src.includes('/fights/' + id + '/media/') && v.readyState >= 2 && !v.seeking
  }, fid)
}
async function openFromLibrary(fight) {
  await el('nav a[href="#library"]').click()
  await page.getByLabel('전투 검색').fill(fight.filename)
  await el('.entry-open').click()
}
async function checkMemo(fight) {
  // Intercept autosaves so the smoke test can also run on a real library.
  await page.evaluate(() => {
    const fetch = window.fetch
    window.memoWrites = []
    let mark
    window.fetch = async (url, options) => {
      if (options?.method === 'PATCH' && /\/api\/fights\/\d+$/.test(url)) {
        window.reviewNote = JSON.parse(options.body).note
        return Response.json({ ok: true })
      }
      if (!String(url).includes('/bookmarks')) return fetch(url, options)
      const { method, body } = options
      if (window.failSave) {
        window.failSave = false
        return Response.json({ error: '저장 실패 테스트' }, { status: 400 })
      }
      mark = { ...mark, ...JSON.parse(body), id: -1 }
      window.memoWrites.push({ url, method, mark })
      if (window.holdSave) {
        window.holdSave = false
        await new Promise((resolve) => (window.releaseSave = resolve))
      }
      return Response.json(mark)
    }
  })
  const saved = async () => {
    await el('.memo-actions small').filter({ hasText: '저장됨' }).waitFor()
    return page.evaluate(() => window.memoWrites.at(-1).mark)
  }
  const before = await video.boundingBox()
  await page.keyboard.press('b')
  const canvas = page.getByLabel('영상 위에 그리기')
  await canvas.waitFor()
  assert.deepEqual(await canvas.boundingBox(), before)
  assert.ok(await video.evaluate((v) => v.paused))
  assert.equal(await el('.memo-palette button').count(), 5)
  const hasInk = () =>
    canvas.evaluate((c) =>
      c
        .getContext('2d')
        .getImageData(c.width / 2 - 6, c.height / 2 - 6, 12, 12)
        .data.some(Boolean),
    )
  const x = before.x + before.width / 2,
    y = before.y + before.height / 2
  const thickness = page.getByRole('slider', { name: '선 두께' })
  assert.equal(await thickness.inputValue(), '6')
  assert.equal(await button('실선').getAttribute('aria-pressed'), 'true')
  await thickness.press('End')
  await button('직선').click()
  assert.equal(await page.evaluate(() => window.memoWrites.length), 0)
  await page.evaluate(() => (window.holdSave = true))
  for (const style of ['점선', '실선']) {
    await button(style).dblclick()
    assert.equal(await button(style).getAttribute('aria-pressed'), 'true')
    await page.mouse.move(x - 80, y)
    await page.mouse.down()
    await page.mouse.move(x + 80, y)
    await page.mouse.up()
    const gaps = await canvas.evaluate((c) => {
      const ctx = c.getContext('2d')
      const row = ctx.getImageData(c.width / 2 - 50, Math.round(c.height / 2), 100, 1)
      return row.data.some((v, i) => i % 4 === 3 && v === 0)
    })
    assert.equal(gaps, style === '점선')
    assert.equal(await canvas.evaluate((c) => c.getContext('2d').lineWidth), 20)
    if (style === '점선') {
      await page.getByLabel('메모 내용').fill('진입')
      assert.equal(await page.evaluate(() => window.memoWrites.length), 1)
      await page.evaluate(() => window.releaseSave())
      assert.equal((await saved()).note, '진입')
    }
    assert.equal((await saved()).drawing[0].dashed, style === '점선')
    await button('실행 취소').click()
    assert.deepEqual((await saved()).drawing, [])
  }
  await thickness.press('Home')
  await button('화살표').click()
  await button('점선').click()
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 100, y + 50)
  await page.mouse.up()
  assert.ok(await hasInk())
  assert.equal(await canvas.evaluate((c) => c.getContext('2d').lineWidth), 1)
  await button('지우개').click()
  assert.ok(await thickness.isDisabled())
  await page.mouse.click(x + 100, y + 50)
  assert.ok(!(await hasInk()))
  assert.deepEqual((await saved()).drawing, [])
  await page.keyboard.press('Control+z')
  assert.ok(await hasInk())
  assert.equal((await saved()).drawing[0].tool, 'arrow')
  await button('다시 실행').click()
  assert.ok(!(await hasInk()))
  assert.deepEqual((await saved()).drawing, [])
  await button('실행 취소').click()
  await button('텍스트').click()
  assert.ok(await button('실선').isDisabled())
  assert.ok(await button('점선').isDisabled())
  await page.mouse.click(x, y - 80)
  await page.getByLabel('그림 텍스트').fill('이탈 방향')
  assert.equal((await saved()).drawing[1].text, '이탈 방향')
  await page.keyboard.press('Enter')
  assert.ok(await button('다시 실행').isDisabled())
  await page.getByLabel('메모 내용').fill('이탈')
  const memo = await saved()
  assert.equal(memo.note, '이탈')
  assert.equal(memo.drawing.length, 2)
  const writes = await page.evaluate(() => window.memoWrites)
  assert.equal(writes[0].method, 'POST')
  assert.ok(writes.slice(1).every((r) => r.method === 'PATCH' && r.url.endsWith('/bookmarks/-1')))
  await page.evaluate(() => {
    navigator.clipboard.write = async ([item]) => {
      const image = await createImageBitmap(await item.getType('image/png'))
      window.copiedSize = [image.width, image.height]
    }
  })
  await button('이미지 복사').click()
  await page.getByText('이미지 복사 완료').waitFor()
  assert.deepEqual(await page.evaluate(() => window.copiedSize), [fight.width, fight.height])
  const [download] = await Promise.all([page.waitForEvent('download'), button('PNG 저장').click()])
  const png = readFileSync(await download.path())
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [fight.width, fight.height])
  await el('.tabs')
    .getByRole('button', { name: /이벤트/ })
    .click()
  await button('연결 및 설정').click()
  await el('dialog').waitFor()
  await page.keyboard.press('Escape')
  await el('dialog').waitFor({ state: 'detached' })
  await el('.tabs').getByRole('button', { name: /메모/ }).click()
  assert.ok(await hasInk())
  await page.keyboard.press('Escape')
  await canvas.waitFor({ state: 'detached' })
  assert.equal(await page.evaluate(() => window.memoWrites.length), writes.length)
  await el('.memo-caption > button').click()
  await page.evaluate(() => (window.failSave = true))
  await page.getByLabel('메모 내용').fill('수정')
  await el('.memo-actions small').filter({ hasText: '저장 실패' }).waitFor()
  await button('완료').click()
  await el('.memo-caption > button[title="수정"]').waitFor()
  assert.equal(await page.evaluate(() => window.memoWrites.at(-1).mark.note), '수정')
  const otherMemo = el('.marker.book:not([title*=" · 수정 · "])').last()
  if (await otherMemo.count()) {
    await el('.memo-caption > button').click()
    await page.evaluate(() => {
      window.holdSave = true
      window.releaseSave = null
    })
    await page.getByLabel('메모 내용').fill('변경')
    await page.waitForFunction(() => !!window.releaseSave)
    await otherMemo.click()
    await canvas.waitFor({ state: 'detached' })
    const title = await el('.memo-caption > button').getAttribute('title')
    await page.evaluate(() => window.releaseSave())
    await el('.marker.book[title*=" · 변경 · "]').waitFor({ state: 'attached' })
    assert.equal(await el('.memo-caption > button').getAttribute('title'), title)
  }
  await button('복기 메모').click()
  await el('dialog textarea').fill('다음 교전')
  await page.waitForFunction(() => window.reviewNote === '다음 교전')
  await button('완료').click()
  await el('dialog').waitFor({ state: 'detached' })
  await page.reload()
  await ready(fight.id)

  await button('메모 추가').click()
  const { bookmarks } = await get('fights/' + fight.id)
  const i = bookmarks.findLastIndex((m) => m.drawing.length)
  if (i >= 0) {
    await el('.marker.book').nth(i).click()
    await waitSeek(bookmarks[i].ms / 1000)
    await page.getByLabel('저장한 메모 그림').waitFor()
    assert.ok(await video.evaluate((v) => v.paused))
  } else {
    await slide(0.25)
    await waitFraction(0.25, fight.duration / 1000, (await graphBox()).width)
  }
  await canvas.waitFor({ state: 'detached' })
}
async function checkNearest(entries) {
  if (!entries.length) {
    assert.equal(await el('.feed .empty').count(), 1)
    return
  }
  const ms = Number(await el('.scrubber input').inputValue())
  const closest = entries
    .map((r) => r.event.ms)
    .reduce((a, b) => (Math.abs(b - ms) < Math.abs(a - ms) ? b : a))
  await el('.combat-row.on[data-ms="' + closest + '"]')
    .first()
    .waitFor()
  const selected = await el('.combat-row.on').evaluateAll((nodes) =>
    nodes.map((node) => +node.dataset.ms),
  )
  assert.ok(selected.every((t) => t === closest))
  const [active, area] = await Promise.all([
    el('.combat-row.on').first().boundingBox(),
    el('.feed .rows').boundingBox(),
  ])
  assert.ok(active.y >= area.y - 1 && active.y < area.y + area.height)
}

async function openFilters() {
  const rows = el('.feed .rows')
  const before = await rows.evaluate((node) => [node.clientHeight, node.scrollTop])
  await button('필터').click()
  await filterPopup.waitFor()
  await el('.feed .filter-toggle[aria-expanded="true"]').waitFor()
  assert.deepEqual(await rows.evaluate((node) => [node.clientHeight, node.scrollTop]), before)
  const box = await filterPopup.boundingBox()
  const { width, height } = page.viewportSize()
  assert.ok(box.x >= 0 && box.x + box.width <= width)
  assert.ok(box.y >= 0 && box.y + box.height <= height)
  assert.ok(
    await filterPopup
      .locator('.log-filters button')
      .evaluateAll((buttons) => buttons.every((b) => b.scrollWidth <= b.clientWidth)),
  )
}

async function checkNoFilters() {
  assert.equal(await el('.feed .filter-badge').textContent(), '0')
  assert.equal(await button('전체').getAttribute('aria-pressed'), 'false')
  assert.equal(await el('.log-count').textContent(), '0건')
  assert.equal(await el('.combat-row').count(), 0)
  assert.equal(await button('이전 이벤트').isDisabled(), true)
  assert.equal(await button('다음 이벤트').isDisabled(), true)
}

async function checkTackle(events) {
  const attempts = events.filter((e) => e.kind === 'warp' || e.kind === 'scramble')
  assert.equal(await el('.warp-lane').count(), attempts.length ? 1 : 0)
  if (!attempts.length) return
  assert.equal((await el('.warp-lane .lane-label').textContent()).trim(), 'Tackle')
  assert.ok(
    (await el('.warp-lane .lane-label img').getAttribute('src')).endsWith(
      '/' + logFilters.scramble.icon + '.png',
    ),
  )
  const markers = await el('.warp-marker').evaluateAll((nodes) =>
    nodes.map((node) => {
      const entry = (el) => [el.dataset.kind, Number(el.dataset.ms)]
      const arrows = (el) => ({
        outgoing: !!el.querySelector('.tackle-icon .dealt'),
        incoming: !!el.querySelector('.tackle-icon .taken'),
      })
      const choices = node.popoverTargetElement?.querySelectorAll('.warp-choice')
      const letter = node.querySelector('.tackle-letter')
      const box = node.getBoundingClientRect()
      const text = letter.getBoundingClientRect()
      return {
        primary: entry(node),
        rows: choices ? Array.from(choices, entry) : [entry(node)],
        directions: arrows(node),
        details: choices ? Array.from(choices, arrows) : [arrows(node)],
        size: [node.offsetWidth, node.offsetHeight],
        letter: letter.textContent,
        centered:
          Math.abs(text.left + text.right - box.left - box.right) < 1 &&
          Math.abs(text.top + text.bottom - box.top - box.bottom) < 1,
        label: node.getAttribute('aria-label'),
        icons: choices ? Array.from(choices, (b) => b.querySelector('img').src) : [],
        count: Number(node.dataset.count),
      }
    }),
  )
  assert.ok(
    markers.every((m) => m.centered),
    'Tackle letters stay centered with arrows and counts',
  )
  assert.deepEqual(
    markers.flatMap((m) => m.rows),
    attempts.map((e) => [e.kind, e.ms]),
  )
  let index = 0
  for (const { primary, rows, letter, label, icons, count, directions, details, size } of markers) {
    const expected = rows.find(([kind]) => kind === 'scramble') ?? rows[0]
    const members = attempts.slice(index, index + count)
    index += count
    assert.deepEqual(directions, attemptDirections(members))
    assert.deepEqual(
      details,
      members.map((e) => attemptDirections([e])),
    )
    assert.deepEqual(size, [24, 24])
    assert.deepEqual(primary, expected)
    assert.equal(count, rows.length)
    assert.equal(letter, expected[0] === 'scramble' ? 'S' : 'D')
    assert.ok(label.startsWith(logFilters[expected[0]].label))
    if (count > 1) {
      assert.equal(icons.length, count)
      members.forEach((e, i) => assert.ok(icons[i].endsWith('/eve/' + logFilters[e.kind].icon + '.png')))
    }
  }
}

async function checkWarfare(events, duration) {
  const energy = events.filter((e) => e.kind === 'energy')
  const counts = (kind) => events.filter((e) => e.kind === kind).length
  await checkTackle(events)
  assert.equal(await el('.capacitor-lane .graph').count(), energy.length ? 2 : 0)
  const logCount = await el('.feed .log-count').textContent()
  await button('타임라인 필터').click()
  await timelinePopup.waitFor()
  const initial = await timelinePopup.boundingBox()
  assert.equal(await timelinePopup.locator('[aria-pressed="true"]').count(), timelineFilters.length)
  await button('전체 해제').click()
  assert.equal(await el('.warp-lane,.capacitor-lane').count(), 0)
  assert.equal(await el('.damage .graph').count(), 2)
  assert.equal(await el('.feed .log-count').textContent(), logCount)
  for (const kind of timelineFilters) {
    const choice = timelinePopup.getByRole('button', { name: logFilters[kind].label, exact: true })
    assert.ok(
      (await choice.locator('img').getAttribute('src')).endsWith('/' + logFilters[kind].icon + '.png'),
    )
    assert.equal(await choice.locator('small').textContent(), number(counts(kind)))
    await choice.click()
    assert.equal(await el('.warp-lane,.capacitor-lane').count(), counts(kind) ? 1 : 0)
    await checkTackle(events.filter((e) => e.kind === kind))
    assert.deepEqual(await timelinePopup.boundingBox(), initial)
    await choice.click()
  }
  await button('전체 선택').click()
  await page.keyboard.press('Escape')
  await timelinePopup.waitFor({ state: 'hidden' })
  const group = el('.warp-marker[aria-haspopup]').first()
  const marker = (await group.count()) ? group : el('.warp-marker').first()
  if (await marker.count()) {
    const ms = Number(await marker.getAttribute('data-ms'))
    const kinds = await marker.evaluate((node) => {
      const choices = node.popoverTargetElement?.querySelectorAll('.warp-choice')
      return choices ? Array.from(choices, (choice) => choice.dataset.kind) : [node.dataset.kind]
    })
    await marker.hover()
    await el('.peek-tackle').first().waitFor()
    const summary = await el('.peek-tackle').evaluateAll((rows) =>
      rows.map((row) => [
        row.querySelector('img').getAttribute('src'),
        row.querySelector('span').textContent,
        row.querySelector('small')?.textContent ?? '',
      ]),
    )
    assert.deepEqual(
      summary,
      ['scramble', 'warp']
        .filter((key) => kinds.includes(key))
        .map((key) => [
          '/assets/eve/' + logFilters[key].icon + '.png',
          logFilters[key].label,
          kinds.length > 1 ? '×' + kinds.filter((kind) => kind === key).length : '',
        ]),
    )
    await marker.click()
    await waitSeek(ms / 1000)
    if (await group.count()) {
      const choices = el('.warp-choices:popover-open')
      await choices.waitFor()
      const box = await choices.boundingBox()
      assert.ok(box.x >= 0 && box.x + box.width <= page.viewportSize().width)
      assert.equal(
        await choices.locator('.warp-choice').count(),
        Number(await marker.getAttribute('data-count')),
      )
      const last = choices.locator('.warp-choice').last()
      const lastMs = Number(await last.getAttribute('data-ms'))
      await last.click()
      await waitSeek(lastMs / 1000)
      await choices.waitFor({ state: 'hidden' })
    }
  }
  if (energy.length) {
    const label = el('.capacitor-lane .lane-label')
    assert.ok(
      (await label.locator('img').getAttribute('src')).endsWith('/' + logFilters.energy.icon + '.png'),
    )
    const { x, y, width, height } = await el('.capacitor-lane .lane-track').boundingBox()
    const fraction = Math.min(1, (energy[0].ms + 500) / duration)
    await page.mouse.click(x + width * fraction, y + height / 2)
    await waitFraction(fraction, duration / 1000, width)
    const time = Number(await el('.scrubber input').inputValue())
    for (const seconds of [1, 5, 10, 30]) {
      await choose('그래프 집계 구간', String(seconds))
      const sample = sampleAt(series(energy, seconds, 'capacitor').points, time)
      const net = sample.dealt - sample.taken
      const magnitude = dps(Math.abs(net))
      const expected = magnitude === '0' ? '0' : (net > 0 ? '+' : '−') + magnitude
      assert.equal(await label.locator('b').textContent(), expected)
      assert.equal(await label.locator('b').getAttribute('title'), expected + ' GJ/s')
      assert.equal(
        await label.locator('b').getAttribute('class'),
        expected === '0' ? 'cap-zero' : net > 0 ? 'cap-gain' : 'cap-loss',
      )
    }
  }
}

async function checkCombatFeed(events) {
  assert.equal(await button('이벤트').getAttribute('aria-pressed'), 'true')
  assert.equal(await button('현재 시점').count(), 0)
  assert.equal(await button('EWAR 로그').count(), 0)
  const entries = combatLog(events)
  await checkNearest(entries)
  assert.equal(await button('필터').getAttribute('aria-expanded'), 'false')
  assert.equal(await filterPopup.isVisible(), false)
  await openFilters()
  assert.equal(await el('.feed .filter-badge').textContent(), String(filterKeys.length))
  assert.equal(await button('전체').getAttribute('aria-pressed'), 'true')
  assert.equal(await el('.feed .log-filters button[aria-pressed="true"]').count(), filterKeys.length)
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll('.item-icon')).every((img) => img.naturalWidth),
  )
  const omit = entries[0]?.filter ?? filterKeys[0]
  await button(logFilters[omit].label).click()
  assert.equal(await el('.combat-row[data-filter="' + omit + '"]').count(), 0)
  await checkNearest(entries.filter((entry) => entry.filter !== omit))
  await button(logFilters[omit].label).click()
  await button('전체 해제').click()
  await checkNoFilters()
  assert.equal(await el('.feed .log-filters button[aria-pressed="true"]').count(), 0)
  const visible = []
  for (const key of filterKeys) {
    const matches = filterLog(entries, [key])
    const choice = button(logFilters[key].label)
    const file = key.startsWith('drone') ? '2486-render.jpg' : logFilters[key].icon + '.png'
    assert.equal(await choice.locator('img').getAttribute('src'), '/assets/eve/' + file)
    assert.equal(await choice.locator('small').textContent(), number(matches.length))
    if (matches.length) visible.push(key)
    await choice.click()
    assert.equal(await choice.getAttribute('aria-pressed'), 'true')
    assert.equal(await el('.log-count').textContent(), number(matches.length) + '건')
    assert.equal(await el('.combat-row:not([data-filter="' + key + '"])').count(), 0)
    await checkNearest(matches)
    await choice.click()
    await checkNoFilters()
  }
  if (visible.length > 1) {
    const keys = visible.slice(-2)
    for (const key of keys) await button(logFilters[key].label).click()
    const matches = filterLog(entries, keys)
    assert.equal(await el('.log-count').textContent(), number(matches.length) + '건')
    await checkNearest(matches)
    await page.keyboard.press('Escape')
    await filterPopup.waitFor({ state: 'hidden' })
    await el('.feed .filter-toggle:focus').waitFor()
    assert.equal(await el('.feed .filter-badge').textContent(), '2')
    await checkNearest(matches)
    await openFilters()
    for (const key of keys)
      assert.equal(await button(logFilters[key].label).getAttribute('aria-pressed'), 'true')
    await button('전체').click()
  } else {
    await button('전체 선택').click()
    await button('필터 닫기').click()
  }
  await filterPopup.waitFor({ state: 'hidden' })
  assert.equal(await el('.feed .filter-badge').textContent(), String(filterKeys.length))
  assert.equal(await button('전체').getAttribute('aria-pressed'), 'true')
  await button('전체').press('Space')
  await checkNoFilters()
  await button('전체').click()
  assert.equal(await el('.log-count').textContent(), number(entries.length) + '건')
  await checkNearest(entries)
  if (!entries.length) return
  const ms = entries[0].event.ms
  await el('.combat-row').first().click()
  await waitSeek(ms / 1000)
  const next = entries.find((entry) => entry.event.ms > ms)
  if (next) {
    await button('다음 이벤트').click()
    await waitSeek(next.event.ms / 1000)
    await button('이전 이벤트').click()
    await waitSeek(ms / 1000)
  }
  const rows = el('.rows')
  if (await rows.evaluate((el) => el.scrollHeight > el.clientHeight + 80)) {
    await rows.hover()
    await page.mouse.wheel(0, 300)
    await page.waitForFunction(() => document.querySelector('.rows').scrollTop > 40)
    await openFilters()
    await button('필터').click()
    await filterPopup.waitFor({ state: 'hidden' })
    await button('현재 재생 위치 따라가기').click()
    await page.waitForFunction(() => document.querySelector('.rows').scrollTop === 0)
    const track = await el('.log-scroll').boundingBox()
    await page.mouse.move(track.x + track.width / 2, track.y + 12)
    await page.mouse.down()
    await page.mouse.move(track.x + track.width / 2, track.y + track.height / 2, { steps: 4 })
    await page.mouse.up()
    await page.waitForFunction(() => document.querySelector('.rows').scrollTop > 40)
    await waitSeek(ms / 1000)
    await button('현재 재생 위치 따라가기').click()
    await checkNearest(entries)
  }
}
try {
  const fights = await get('fights')
  assert.ok(fights.length, 'Supply a catalog with completed recordings')
  await page.goto(base)
  await ready(fights[0].id)
  assert.equal(await el('.damage .graph').count(), 2)
  assert.equal(await el('.clip,.playlist-items').count(), 0)
  assert.equal(await page.getByText('전투 목록').count(), 0)
  const player = await el('.player').boundingBox()
  const sidebar = await el('.feed').boundingBox()
  assert.ok(sidebar.x > player.x + player.width)
  assert.equal(sidebar.y, player.y)
  await button('사이드바 접기').click()
  assert.equal(await el('.feed').isVisible(), false)
  assert.ok((await el('.player').boundingBox()).width > player.width)
  await button('사이드바 펼치기').click()
  await el('.feed').waitFor()
  for (const [index, f] of fights.entries()) {
    const detail = await get('fights/' + f.id)
    if (index) await openFromLibrary(f)
    await ready(f.id)
    const info = await video.evaluate((v) => [v.videoWidth, v.videoHeight, v.currentTime])
    assert.deepEqual(info, [f.width, f.height, 0])
    assert.equal(await el('.screen audio').count(), f.tracks > 1 ? 1 : 0)
    if (new Set(detail.speech.map((s) => s.user_id)).size > 4)
      await el('.lane-label .text-action').click()
    assert.equal(await el('.segment').count(), detail.speech.length)
    const stats = totals(detail.events)
    assert.deepEqual([stats.dealt, stats.taken], [f.dealt, f.taken])
    for (const kind of ['dealt', 'taken'])
      assert.equal(
        await el('.figures .' + kind + ' b').textContent(),
        stats[kind].toLocaleString('en-US'),
      )
    const view = await el('.screen').boundingBox()
    assert.ok(Math.abs(view.width / view.height - 16 / 9) < 0.003)
    assert.equal(await el('.important,.marker:not(.book)').count(), 0)
    await checkCombatFeed(detail.events)
    await checkWarfare(detail.events, f.duration)
    const r = await page.request.get(new URL('/api/fights/' + f.id + '/media/video.mp4', base).href, {
      headers: { Range: 'bytes=1024-2047' },
    })
    assert.equal(r.status(), 206)
    assert.equal((await r.body()).length, 1024)
    for (const fraction of [0.64, 0.97, 0.23]) {
      await slide(fraction)
      const expected = Number(await el('.scrubber input').inputValue()) / 1000
      assert.ok(Math.abs(expected - (f.duration * fraction) / 1000) < f.duration / 400000)
      await waitSeek(expected)
      await checkNearest(combatLog(detail.events))
    }
    const paused = await position()
    await button('재생').click()
    await page.waitForFunction(
      (t) => document.querySelector('.screen video')?.currentTime > t + 0.6,
      paused,
    )
    if (f.tracks > 1) {
      await page.waitForFunction(() => {
        const a = document.querySelector('.screen audio'),
          v = document.querySelector('.screen video')
        return !a.paused && !a.seeking && Math.abs(v.currentTime - a.currentTime) < 0.13
      })
    }
    await button('일시 정지').click()
    await page.waitForFunction(() => document.querySelector('.screen video').paused)
    assert.equal(await el('.video-error').count(), 0)
    console.log(
      name,
      'OK',
      f.id,
      f.tracks + ' tracks',
      detail.events.length + ' rows',
      stats.dealt + '/' + stats.taken,
    )
  }
  const f = fights[0]
  await openFromLibrary(f)
  await ready(f.id)
  await button('5초 앞으로').click()
  await waitSeek(5)
  await button('다음 프레임 (.)').click()
  await waitSeek(5 + 1 / f.fps)
  assert.ok(Math.abs((await position()) - (5 + 1 / f.fps)) < 0.008)
  await page.keyboard.press(',')
  await waitSeek(5)
  await page.keyboard.press('Shift+ArrowRight')
  await waitSeek(6)
  await button('반복 시작점').click()
  await page.keyboard.press('Shift+ArrowRight')
  await waitSeek(7)
  await button('반복 종료점').click()
  await waitSeek(6)
  await button('필터').press('Space')
  await filterPopup.waitFor()
  await page.keyboard.press('Escape')
  await filterPopup.waitFor({ state: 'hidden' })
  assert.ok(await video.evaluate((v) => v.paused))
  assert.ok(await button('반복 종료 (R)').isVisible())
  await choose('재생 속도', '2')
  await button('재생').click()
  await page.waitForFunction(() => document.querySelector('.screen video').currentTime > 6.52)
  await page.waitForFunction(() => document.querySelector('.screen video').currentTime < 6.4)
  await button('일시 정지').click()
  await button('반복 종료 (R)').click()
  assert.equal(await video.evaluate((v) => v.playbackRate), 2)
  if (f.tracks > 1) {
    await button('마이크 음소거').click()
    assert.equal(await el('.screen audio').evaluate((a) => a.volume), 0)
    assert.ok(await video.evaluate((v) => v.volume > 0))
    await button('마이크 소리 켜기').click()
    await button('게임 및 Discord 음소거').click()
    assert.equal(await video.evaluate((v) => v.volume), 0)
    assert.ok(await el('.screen audio').evaluate((a) => a.volume > 0))
    await button('게임 및 Discord 소리 켜기').click()
  }
  const selected = await el('.combat-row.on').evaluateAll((nodes) => nodes[0]?.dataset.ms)
  for (const sec of ['1', '5', '10', '30']) {
    await choose('그래프 집계 구간', sec)
    if (selected) assert.equal(await el('.combat-row.on').first().getAttribute('data-ms'), selected)
  }
  await button('확대').click()
  await el('.pan').waitFor()
  await button('전체 구간 맞춤').click()
  await el('.pan').waitFor({ state: 'hidden' })
  const { x, y, width } = await graphBox()
  await page.mouse.move(x + width * 0.3, y + 14)
  await page.mouse.down()
  await page.mouse.move(x + width * 0.47, y + 13, { steps: 7 })
  await page.mouse.up()
  await waitFraction(0.47, f.duration / 1000, width)
  await page.waitForFunction(() => document.querySelector('.peek video')?.readyState >= 2)
  assert.ok((await el('.peek').textContent()).includes('최근 30초'))
  if (f.pilots.length) {
    await choose('Pilot 필터', f.pilots[0])
    const detail = await get('fights/' + f.id)
    await checkNearest(combatLog(filterEvents(detail.events, f.pilots[0])))
    await choose('Pilot 필터', '')
  }
  await button('16:9로 채우기').click()
  assert.equal(await video.evaluate((v) => getComputedStyle(v).objectFit), 'cover')
  await button('원본 전체 보기').click()
  assert.equal(await video.evaluate((v) => getComputedStyle(v).objectFit), 'contain')
  await el('.tabs').getByRole('button', { name: /메모/ }).click()
  await el('.feed .filters .text-action').waitFor()
  await checkMemo(f)
  await el('.tabs')
    .getByRole('button', { name: /발화 기록/ })
    .click()
  if (!f.speech_count) assert.equal(await el('.feed .empty').count(), 1)
  await button('동기화').click()
  const offset = page.getByLabel('로그 오프셋 (초)')
  assert.equal(await offset.getAttribute('step'), '1')
  await button('초기화').click()
  await button('1초 앞당기기').click()
  assert.equal(await offset.inputValue(), '-1')
  await button('1초 늦추기').click()
  assert.equal(await offset.inputValue(), '0')
  await button('닫기').click()
  await button('연결 및 설정').click()
  await page.getByText('현재 발화자', { exact: true }).waitFor()
  assert.equal(await el('dialog input').count(), 0)
  await button('닫기').click()
  await el('nav a[href="#library"]').click()
  await el('.library-entry').first().waitFor()
  assert.equal(await el('.library-entry').count(), fights.length)
  await page.getByLabel('전투 검색').fill(f.filename)
  assert.equal(await el('.library-entry').count(), 1)
  await el('.entry-open').click()
  await ready(f.id)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForFunction(() => document.documentElement.scrollWidth <= 390)
  const timeline = await el('.timeline').boundingBox()
  assert.ok((await el('.feed').boundingBox()).y > timeline.y + timeline.height)
  assert.equal(await el('.sidebar-toggle').isVisible(), false)
  await slide(0.4)
  await waitFraction(0.4, f.duration / 1000, (await graphBox()).width)
  if (name === 'chromium') {
    const client = await page.context().newCDPSession(page)
    await client.send('Emulation.setTouchEmulationEnabled', { enabled: true })
    const { x, y, width, height } = await graphBox()
    const touch = (type, fraction) =>
      client.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: fraction === undefined ? [] : [{ x: x + width * fraction, y: y + height / 2 }],
      })
    await touch('touchStart', 0.13)
    for (const fraction of [0.21, 0.34, 0.46, 0.59, 0.72]) await touch('touchMove', fraction)
    await touch('touchEnd')
    const zoom = await button('확대').boundingBox()
    const tap = [{ x: zoom.x + zoom.width / 2, y: zoom.y + zoom.height / 2 }]
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: tap })
    await touch('touchEnd')
    await el('.pan').waitFor()
    await waitFraction(0.72, f.duration / 1000, width)
    await client.detach()
  }
  for (const [width, height] of [
    [390, 844],
    [320, 650],
    [720, 392],
  ]) {
    await page.setViewportSize({ width, height })
    await button('타임라인 필터').click()
    await timelinePopup.waitFor()
    const box = await timelinePopup.boundingBox()
    assert.ok(box.x >= 0 && box.x + box.width <= width)
    assert.ok(box.y >= 0 && box.y + box.height <= height)
    await button('필터 닫기').click()
    await openFilters()
    await button('필터 닫기').click()
    await filterPopup.waitFor({ state: 'hidden' })
  }
  assert.deepEqual(errors, [])
  console.log(
    name,
    'OK sidebar, EWAR, transport, loop, mixer, graph, zoom, hover, memos, filters, library, mobile',
  )
} catch (err) {
  console.error(
    'Playback diagnostics',
    await page.evaluate(() => {
      const v = document.querySelector('.screen video'),
        a = document.querySelector('.screen audio')
      return {
        path: location.hash,
        video: v && [v.readyState, v.networkState, v.currentTime, v.seeking, v.paused, v.error?.code],
        mic: a && [a.readyState, a.networkState, a.currentTime],
        range: document.querySelector('.scrubber input')?.value,
      }
    }),
    errors,
  )
  throw err
} finally {
  await browser.close()
}
