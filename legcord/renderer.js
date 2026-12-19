module.exports.activate = function activate() {
  if (location.origin !== 'https://discord.com' || window !== window.top) return
  const cleanupKey = Symbol.for('eve-replay.dispose')
  globalThis[cleanupKey]?.()
  const url = 'http://127.0.0.1:__EVE_PORT__/bridge'
  const session = crypto.randomUUID()
  const subscriptions = []
  let flux, previous
  let pending = Promise.resolve()
  let closed = false

  function send(payload, force = false) {
    const state = JSON.stringify(payload)
    if (closed || (!force && previous === state)) return
    previous = state
    const body = JSON.stringify({ session, ...payload, at: Date.now() })
    pending = pending.then(async () => {
      try {
        const result = await fetch(url, {
          method: 'POST',
          body,
          keepalive: !!payload.bye,
          signal: AbortSignal.timeout(2500),
        })
        if (!result.ok) previous = null
      } catch {
        previous = null
      }
    })
  }

  function sample(force = false, boundary = false) {
    if (!flux) return send({ ready: false, error: 'no-shelter' }, force)
    const {
      SelectedChannelStore: selected,
      RTCConnectionStore: rtc,
      VoiceStateStore: voice,
      UserStore: users,
      SpeakingStore: speaking,
      GuildMemberStore: members,
    } = flux.storesFlat ?? {}
    if (!selected || !rtc || !voice || !users || !speaking) {
      return send({ ready: false, error: 'stores' }, force)
    }
    try {
      const me = users.getCurrentUser()?.id
      const channel = selected.getVoiceChannelId()
      const state = { ready: true, channel: null, speakers: [], boundary }
      if (
        !me || !channel || !rtc.isConnected() || rtc.getChannelId() !== channel ||
        voice.getVoiceStateForChannel(channel, me)?.channelId !== channel
      ) {
        return send(state, force)
      }
      state.channel = channel
      const ids = new Set(speaking.getSpeakers())
      if (speaking.isSpeaking(me)) ids.add(me)
      for (const id of ids) {
        if (!speaking.isSpeaking(id)) continue
        const member = voice.getVoiceStateForChannel(channel, id)
        if (member?.channelId !== channel) continue
        const user = users.getUser(id)
        const guild = member.guildId ?? rtc.getGuildId()
        const name = (guild && members?.getNick?.(guild, id)) || user?.globalName || user?.username
        if (name) state.speakers.push({ id, name, self: id === me })
      }
      send(state, force)
    } catch {
      send({ ready: false, error: 'state' }, force)
    }
  }

  function attach() {
    if (flux || !globalThis.shelter?.flux?.dispatcher?.subscribe) return
    flux = globalThis.shelter.flux
    const subscribe = (type, fn) => {
      flux.dispatcher.subscribe(type, fn)
      subscriptions.push(() => flux.dispatcher.unsubscribe(type, fn))
    }
    subscribe('SPEAKING', () => queueMicrotask(() => sample()))
    for (const type of [
      'VOICE_STATE_UPDATES', 'VOICE_CHANNEL_SELECT', 'RTC_CONNECTION_STATE',
      'CONNECTION_OPEN', 'CONNECTION_RESUMED',
    ]) {
      subscribe(type, () => queueMicrotask(() => sample(false, true)))
    }
    subscribe('CONNECTION_CLOSED', () => send({ ready: true, channel: null, speakers: [] }))
  }

  function dispose() {
    send({ bye: true }, true)
    closed = true
    clearInterval(timer)
    for (const off of subscriptions) off()
    window.removeEventListener('pagehide', dispose)
    delete globalThis[cleanupKey]
  }
  function heartbeat() {
    attach()
    sample(true)
  }
  globalThis[cleanupKey] = dispose
  window.addEventListener('pagehide', dispose)
  const timer = setInterval(heartbeat, 4000)
  heartbeat()
}
