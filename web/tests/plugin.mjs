import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const script = readFileSync(new URL('../../legcord/renderer.js', import.meta.url), 'utf8')
const tick = () => new Promise((resolve) => setImmediate(resolve))

function client() {
  const sent = [],
    subscriptions = new Map()
  const self = '100000',
    alt = '200000',
    stranger = '300000'
  const connected = { room: '900000', ready: true }
  const members = new Set([self, alt]),
    speakers = new Set()
  const storesFlat = {
    UserStore: {
      getCurrentUser: () => ({ id: self }),
      getUser: (id) => ({ username: 'fallback', globalName: id === self ? 'Me' : 'Guest' }),
    },
    GuildMemberStore: { getNick: (_, id) => (id === alt ? 'Guild name' : null) },
    RTCConnectionStore: {
      isConnected: () => connected.ready,
      getChannelId: () => connected.room,
      getGuildId: () => '1100000',
    },
    SelectedChannelStore: { getVoiceChannelId: () => connected.room },
    VoiceStateStore: {
      getVoiceStateForChannel: (channelId, id) => (members.has(id) ? { channelId } : null),
    },
    SpeakingStore: { getSpeakers: () => [...speakers], isSpeaking: (id) => speakers.has(id) },
  }
  const dispatcher = {
    subscribe: (type, fn) => subscriptions.set(type, fn),
    unsubscribe: (type) => subscriptions.delete(type),
  }
  const window = { addEventListener() {}, removeEventListener() {} }
  window.top = window
  let heartbeat,
    allow = null,
    offline = false
  const context = {
    window,
    location: { origin: 'https://discord.com' },
    module: { exports: {} },
    shelter: { flux: { dispatcher, storesFlat } },
    crypto,
    queueMicrotask,
    AbortSignal,
    setInterval(fn) {
      heartbeat = fn
      return 0
    },
    clearInterval() {},
    async fetch(url, opts) {
      if (offline) throw new Error('not connected')
      assert.equal(url, 'http://127.0.0.1:__EVE_PORT__/bridge')
      assert.equal(opts.credentials, 'omit')
      const entry = JSON.parse(opts.body)
      sent.push(entry)
      return { ok: true, json: async () => ({ allowed: allow === entry.channel ? allow : null }) }
    },
  }
  vm.runInNewContext(script, context)
  context.module.exports.activate({})
  return {
    sent,
    self,
    alt,
    stranger,
    speakers,
    members,
    connected,
    subscriptions,
    heartbeat,
    allow: (id) => {
      allow = id
    },
    disconnect: (value) => {
      offline = value
    },
    dispose: () => vm.runInContext("globalThis[Symbol.for('eve-replay.dispose')]()", context),
    speak(id, flags = 1, ctx = 'default') {
      if (ctx === 'default') {
        if (flags & 1 && !(flags & 8)) speakers.add(id)
        else speakers.delete(id)
      }
      subscriptions.get('SPEAKING')({
        type: 'SPEAKING',
        context: ctx,
        userId: id,
        speakingFlags: flags,
        voiceDb: -41,
      })
    },
  }
}

test('no speaker data outside consent, voice context and current channel', async () => {
  const c = client()
  await tick()
  c.speak(c.alt)
  c.speak(c.stranger)
  await tick()
  assert.deepEqual(c.sent.at(-1).speakers, [])
  c.allow(c.connected.room)
  c.heartbeat()
  await tick()
  assert.deepEqual(c.sent.at(-1).speakers, [{ id: c.alt, name: 'Guild name', self: false }])
  c.speak(c.self)
  await tick()
  assert.deepEqual(c.sent.at(-1).speakers, [
    { id: c.alt, name: 'Guild name', self: false },
    { id: c.self, name: 'Me', self: true },
  ])
  assert.ok(!JSON.stringify(c.sent).includes('voiceDb'))
  const count = c.sent.length
  c.speak(c.alt, 2, 'stream')
  await tick()
  assert.equal(c.sent.length, count)
  c.speak(c.alt, 2)
  await tick()
  assert.equal(c.sent.at(-1).speakers.length, 1)
  c.connected.room = '999999'
  c.subscriptions.get('VOICE_CHANNEL_SELECT')()
  await tick()
  assert.deepEqual(c.sent.at(-1).speakers, [])
  c.dispose()
  await tick()
  assert.equal(c.subscriptions.size, 0)
  assert.equal(c.sent.at(-1).bye, true)
})
test('leave, channel loss, resync and server reconnect', async () => {
  const c = client()
  c.allow(c.connected.room)
  await tick()
  c.heartbeat()
  await tick()
  c.speak(c.alt)
  await tick()
  c.members.delete(c.alt)
  c.subscriptions.get('VOICE_STATE_UPDATES')()
  await tick()
  assert.deepEqual(c.sent.at(-1).speakers, [])
  c.connected.ready = false
  c.subscriptions.get('RTC_CONNECTION_STATE')()
  await tick()
  assert.equal(c.sent.at(-1).channel, null)
  c.disconnect(true)
  c.connected.ready = true
  c.speak(c.self)
  c.heartbeat()
  await tick()
  c.disconnect(false)
  c.heartbeat()
  await tick()
  assert.deepEqual(c.sent.at(-1).speakers, [{ id: c.self, name: 'Me', self: true }])
  c.allow(null)
  c.heartbeat()
  await tick()
  assert.deepEqual(c.sent.at(-1).speakers, [])
  c.dispose()
})
