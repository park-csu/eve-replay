// Legcord 1.3.0 runtime plugin. Its renderer bootstrap calls module.exports.activate.
// Installer substitutes a random local bridge key. Nothing from Discord authenticates the bridge.
module.exports.activate = function activate(api) {
  if (location.origin !== 'https://discord.com' || window !== window.top) return
  const cleanupKey = Symbol.for('eve-replay.dispose')
  globalThis[cleanupKey]?.()
  const url = 'http://127.0.0.1:__EVE_PORT__/bridge'
  const session = crypto.randomUUID()
  let flux, timer, previous, closed = false, allowed = null, events = 0
  const startedAt = Date.now()
  let pending = Promise.resolve(), waiting = 0
  const subscriptions = []
  const fields = ['UserStore','SelectedChannelStore','VoiceStateStore','SpeakingStore','RTCConnectionStore']
  const id = value => typeof value === 'string' && /^\d{5,22}$/.test(value)

  // Legcord 1.3 blocks arbitrary loopback WebSockets. Keep this a single,
  // ordered HTTP stream of transitions and one snapshot every four seconds.
  function send(payload, force = false) {
    const state = JSON.stringify(payload)
    if ((!force && previous === state) || waiting >= 24 || closed) return
    previous = state
    const body = JSON.stringify({key:'__EVE_LOCAL_KEY__',session,...payload,events,at:Date.now()})
    waiting++
    pending = pending.then(async () => {
      try {
        const result = await fetch(url,{method:'POST',body,credentials:'omit',redirect:'error',
          cache:'no-store',referrerPolicy:'no-referrer',keepalive:!!payload.bye,signal:AbortSignal.timeout(2500)})
        if (!result.ok) throw new Error('bridge')
        const policy = await result.json()
        if(!closed && policy.allowed !== allowed) {
          allowed=policy.allowed
          sample(true)
        }
      } catch {
        allowed=null
        previous=null
      } finally {
        waiting--
      }
    })
  }

  function sample(force = false, boundary = false) {
    try {
      const stores = flux?.storesFlat
      if (!stores || fields.some(field => !stores[field])) {
        send({ready:false, error:Date.now()-startedAt<15000 || stores?'stores':'no-shelter'},force)
        return
      }
      const {SelectedChannelStore:selected, RTCConnectionStore:rtc, VoiceStateStore:voice,
        UserStore:users, SpeakingStore:speaking, GuildMemberStore:members} = stores
      const me = users.getCurrentUser()?.id
      const channel = selected.getVoiceChannelId()
      const state = {ready:true, channel:null, speakers:[], boundary}
      if (!id(me) || !id(channel) || !rtc.isConnected() || rtc.getChannelId() !== channel ||
        voice.getVoiceStateForChannel(channel,me)?.channelId !== channel) {
        send(state,force)
        return
      }
      state.channel = channel
      if (allowed !== channel) {
        send(state,force)
        return
      }
      // Only the default voice context and the VOICE flag count. Sound sharing
      // and streams can have SPEAKING actions without a person speaking.
      const ids = new Set(speaking.getSpeakers())
      if (speaking.isSpeaking(me)) ids.add(me)
      for (const userId of ids) {
        if (!id(userId) || !speaking.isSpeaking(userId)) continue
        const v = voice.getVoiceStateForChannel(channel,userId)
        if (!v || v.channelId !== channel) continue
        const user = users.getUser(userId)
        const guildId = v.guildId ?? rtc.getGuildId()
        const name = (guildId && members?.getNick?.(guildId,userId)) || user?.globalName || user?.username
        if (typeof name === 'string' && name.trim()) {
          state.speakers.push({id:userId,name:name.slice(0,128),self:userId===me})
        }
      }
      send(state,force)
    } catch {
      send({ready:false,error:'state'},force)
    }
  }

  function attach() {
    if (flux || !globalThis.shelter?.flux?.dispatcher?.subscribe) return
    flux = globalThis.shelter.flux
    const subscribe = (type, fn) => {
      flux.dispatcher.subscribe(type,fn)
      subscriptions.push(() => flux.dispatcher.unsubscribe(type,fn))
    }
    subscribe('SPEAKING', action => {
      if (!action || typeof action.speakingFlags !== 'number' || !id(action.userId)) {
        send({ready:false,error:'shape'})
        return
      }
      if (action.context !== 'default' || !allowed) return
      events++
      // Store updates finish in the same dispatch. Never send voiceDb.
      queueMicrotask(() => sample())
    })
    for (const type of ['VOICE_STATE_UPDATES','VOICE_CHANNEL_SELECT','RTC_CONNECTION_STATE',
                         'CONNECTION_OPEN','CONNECTION_RESUMED','CONNECTION_CLOSED']) {
      subscribe(type,() => queueMicrotask(() => {
        if (type==='CONNECTION_CLOSED') send({ready:true,channel:null,speakers:[],boundary:true},true)
        else sample(false,true)
      }))
    }
  }

  function dispose() {
    send({bye:true},true)
    closed=true
    clearInterval(timer)
    for (const off of subscriptions) off()
    window.removeEventListener('pagehide',dispose)
    delete globalThis[cleanupKey]
  }
  globalThis[cleanupKey]=dispose
  window.addEventListener('pagehide',dispose)
  function heartbeat() {
    attach()
    sample(true)
  }
  timer=setInterval(heartbeat,4000)
  heartbeat()
}
