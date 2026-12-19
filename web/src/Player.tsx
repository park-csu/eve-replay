import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import {
  Crop,
  Scaling,
  ChevronDown,
  Maximize,
  Minimize,
  Mic,
  MicOff,
  Pause,
  Play,
  Repeat2,
  StepBack,
  StepForward,
  Volume2,
  VolumeX,
  Volume1,
  AudioLines,
  RotateCcw,
  RotateCw,
} from 'lucide-react'
import {
  clamp,
  frameStep,
  media,
  releaseMedia,
  speakerColor,
  stamp,
  type Bookmark,
  type Fight,
  type Speech,
  type Loop,
} from './model'
import { Icon } from './controls'
import { MemoEditor, MemoPreview } from './MemoEditor'

function savedLevel(key: string, def: number) {
  const entry = localStorage.getItem(key)
  return entry !== null && Number.isFinite(+entry) ? clamp(+entry, 0, 1) : def
}

export function usePlayback(fight: Fight, bookmarks: Bookmark[]) {
  const video = useRef<HTMLVideoElement>(null)
  const mic = useRef<HTMLAudioElement>(null)
  const [time, setTime] = useState(0)
  const [rate, setRate] = useState(1)
  const [playing, setPlaying] = useState(false)
  const [memoId, setMemoId] = useState<number | null>(null)
  const [draft, setDraft] = useState<Bookmark | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [loop, setLoop] = useState<Loop>([null, null])
  const [game, setGame] = useState(() => savedLevel('game', 0.7))
  const [level, setLevel] = useState(() => savedLevel('mic', 0.75))
  const [full, setFull] = useState(false)
  const loopRef = useRef(loop)
  loopRef.current = loop
  const pending = useRef<number | null>(null)
  const active = useRef(false)
  const seek = useCallback(
    (ms: number) => {
      const v = video.current,
        a = mic.current
      const end =
        v && Number.isFinite(v.duration) ? Math.min(fight.duration, v.duration * 1000) : fight.duration
      const next = clamp(Math.round(ms), 0, end)
      setTime(next)
      pending.current = next
      if (v?.readyState || v?.duration) {
        v.currentTime = next / 1000
        if (a && a.readyState >= 1) a.currentTime = next / 1000
        pending.current = null
      }
    },
    [fight.duration],
  )
  const jump = useCallback(
    (ms: number, memoId: number | null = null) => {
      setDraft(null)
      setMemoId(memoId)
      const [a, b] = loopRef.current
      if (a !== null && b !== null && (ms < a || ms >= b)) setLoop([null, null])
      seek(ms)
    },
    [seek],
  )
  const playMic = useCallback(() => {
    const a = mic.current,
      v = video.current
    if (!v || !a || v.paused || (a.ended && v.currentTime >= a.duration)) return
    if (Math.abs(a.currentTime - v.currentTime) > 0.045) a.currentTime = v.currentTime
    a.playbackRate = v.playbackRate
    if (a.paused)
      void a.play().catch((e) => {
        if (e.name !== 'AbortError') setError('마이크 트랙을 재생할 수 없습니다.')
      })
  }, [])
  function selectMark(mark?: Bookmark) {
    const v = video.current!
    v.pause()
    mic.current?.pause()
    if (mark) jump(mark.ms, mark.id)
    else setMemoId(null)
    return mark ?? { id: 0, ms: Math.round(v.currentTime * 1000), note: '', drawing: [] }
  }
  function editMark(mark?: Bookmark) {
    setDraft(selectMark(mark))
  }
  function finishEdit(mark: Bookmark | null) {
    setDraft(null)
    setMemoId(mark?.id ?? null)
  }
  const toggle = useCallback(() => {
    const v = video.current
    if (!v) return
    if (!v.paused) {
      v.pause()
      mic.current?.pause()
      return
    }
    const [a, b] = loopRef.current
    if (a !== null && b !== null && (v.currentTime * 1000 < a || v.currentTime * 1000 >= b)) seek(a)
    else if (v.ended) seek(0)
    void v.play().catch((e) => {
      if (e.name !== 'AbortError')
        setError('재생할 수 없습니다. 브라우저의 H.264 및 AAC 지원을 확인하세요.')
    })
    playMic()
  }, [playMic, seek])
  const step = useCallback(
    (delta: number) => {
      video.current?.pause()
      mic.current?.pause()
      jump(frameStep(time, delta, fight.fps))
    },
    [time, jump, fight.fps],
  )
  const mark = useCallback(
    (end: boolean) => {
      if (!end) setLoop([time, null])
      else {
        const left = loopRef.current[0]
        if (left === null || time <= left) return
        setLoop([left, time])
        jump(left)
      }
    },
    [time, jump],
  )
  useEffect(() => {
    const v = video.current,
      a = mic.current
    if (v) v.playbackRate = rate
    if (a) a.playbackRate = rate
  }, [rate])
  useEffect(() => {
    if (video.current) video.current.volume = game
    if (mic.current) mic.current.volume = level
    localStorage.setItem('game', String(game))
    localStorage.setItem('mic', String(level))
  }, [game, level])
  useEffect(() => {
    const v = video.current!,
      a = mic.current
    let raf = 0,
      lastCheck = 0,
      lastUpdate = 0
    const tick = (now: number) => {
      if (v.paused) return
      if (!v.seeking && v.readyState >= 2) {
        const ms = Math.round(v.currentTime * 1000)
        const [start, end] = loopRef.current
        if (start !== null && end !== null && ms >= end) seek(start)
        else if (now - lastUpdate >= 30) {
          setTime(ms)
          lastUpdate = now
        }
        if (a && active.current && now - lastCheck > 350 && !a.seeking) {
          const drift = a.currentTime - v.currentTime
          if (Math.abs(drift) > 0.075) a.currentTime = v.currentTime
          if (a.paused) playMic()
          lastCheck = now
        }
      }
      raf = requestAnimationFrame(tick)
    }
    function pause() {
      active.current = false
      a?.pause()
      cancelAnimationFrame(raf)
      setPlaying(false)
      if (!v.seeking) setTime(Math.round(v.currentTime * 1000))
    }
    function wait() {
      active.current = false
      a?.pause()
      setLoading(true)
    }
    function play() {
      if (v.paused) return
      active.current = true
      setMemoId(null)
      setPlaying(true)
      setLoading(false)
      playMic()
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(tick)
    }
    function loaded() {
      if (pending.current !== null) seek(pending.current)
    }
    function ready() {
      setLoading(false)
      if (!v.seeking && pending.current === null) setTime(Math.round(v.currentTime * 1000))
      if (!v.paused) play()
    }
    function ended() {
      const [left, right] = loopRef.current
      if (left !== null && right !== null && right >= Math.round(v.duration * 1000) - 40) {
        seek(left)
        void v.play().catch(() => setPlaying(false))
      } else pause()
    }
    function synced() {
      if (a && Number.isFinite(v.currentTime)) a.currentTime = v.currentTime
    }
    const handlers = {
      pause,
      playing: play,
      waiting: wait,
      seeking: wait,
      loadedmetadata: loaded,
      loadeddata: ready,
      seeked: ready,
      canplay: ready,
      ended,
    }
    for (const [event, fn] of Object.entries(handlers)) v.addEventListener(event, fn)
    a?.addEventListener('loadedmetadata', synced)
    if (v.readyState >= 1) loaded()
    if (v.readyState >= 2) ready()
    function fullscreen() {
      setFull(!!document.fullscreenElement)
    }
    document.addEventListener('fullscreenchange', fullscreen)
    return () => {
      for (const [event, fn] of Object.entries(handlers)) v.removeEventListener(event, fn)
      a?.removeEventListener('loadedmetadata', synced)
      document.removeEventListener('fullscreenchange', fullscreen)
      cancelAnimationFrame(raf)
      releaseMedia(v)
      if (a) releaseMedia(a)
    }
  }, [playMic, seek])

  return {
    video,
    mic,
    time,
    rate,
    setRate,
    playing,
    memo: memoId === null ? null : bookmarks.find((mark) => mark.id === memoId),
    draft,
    selectMark,
    editMark,
    finishEdit,
    loading,
    error,
    setError,
    loop,
    setLoop,
    game,
    setGame,
    level,
    setLevel,
    full,
    jump,
    toggle,
    step,
    mark,
  }
}

type PlayerState = ReturnType<typeof usePlayback>

function Volume({
  mic = false,
  value,
  onChange,
}: {
  mic?: boolean
  value: number
  onChange: (n: number) => void
}) {
  const prev = useRef(0.75)
  const label = mic ? '마이크' : '게임 및 Discord'
  const Glyph = mic ? (value ? Mic : MicOff) : value ? (value < 0.4 ? Volume1 : Volume2) : VolumeX
  function toggle() {
    if (value) prev.current = value
    onChange(value ? 0 : prev.current)
  }
  return (
    <div className="volume">
      <Icon label={label + (value ? ' 음소거' : ' 소리 켜기')} icon={Glyph} action={toggle} size={16} />
      <input
        type="range"
        min={0}
        max={1}
        step={0.01}
        value={value}
        aria-label={label + ' 음량'}
        title={label + ' ' + Math.round(value * 100) + '%'}
        onChange={(e) => onChange(+e.target.value)}
        style={{ '--range': value * 100 + '%' } as CSSProperties}
      />
    </div>
  )
}

export function Player({
  fight,
  p,
  active,
  repeat,
  onMemoChange,
}: {
  fight: Fight
  p: PlayerState
  active: Speech[]
  repeat: () => void
  onMemoChange: (change: Bookmark | string | null) => void
}) {
  const { draft } = p
  const box = useRef<HTMLDivElement>(null)
  const screen = useRef<HTMLDivElement>(null)
  const [fill, setFill] = useState(() => localStorage.getItem('video-fit') === 'fill')
  function changeFit() {
    localStorage.setItem('video-fit', fill ? 'contain' : 'fill')
    setFill(!fill)
  }
  const [a, b] = p.loop
  const inReplay = fight.replay !== null && p.time < fight.replay
  function fullscreen() {
    if (document.fullscreenElement) void document.exitFullscreen()
    else if (box.current?.requestFullscreen) void box.current.requestFullscreen()
    else
      (
        p.video.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null
      )?.webkitEnterFullscreen?.()
  }
  return (
    <div className="player" ref={box}>
      <div
        ref={screen}
        className={'screen' + (fill ? ' fill' : '')}
        onClick={draft ? undefined : p.toggle}
        onDoubleClick={draft ? undefined : fullscreen}
      >
        <video
          ref={p.video}
          src={media(fight, 'video.mp4')}
          playsInline
          preload="auto"
          aria-label="전투 녹화"
          poster={media(fight, 'thumb.jpg')}
          onError={() => p.setError('영상 로드 실패 · H.264 지원 및 미디어 캐시를 확인하세요.')}
        />
        {fight.tracks > 1 && <audio ref={p.mic} preload="auto" src={media(fight, 'mic.m4a')} />}
        {!draft && p.memo && (
          <MemoPreview fight={fight} mark={p.memo} screen={screen.current!} edit={p.editMark} />
        )}
        <div className="speaker-overlay">
          {inReplay && (
            <div className="replay-flag">
              <RotateCcw size={12} />
              REPLAY BUFFER
            </div>
          )}
          {active.map((s) => (
            <button
              key={s.id}
              style={{ color: speakerColor(s.user_id) }}
              onClick={(e) => {
                e.stopPropagation()
                p.jump(s.start_ms)
              }}
            >
              <AudioLines size={16} />
              {s.nickname}
            </button>
          ))}
        </div>
        {p.error ? (
          <div className="video-error">{p.error}</div>
        ) : p.loading ? (
          <span className="loading" />
        ) : null}
      </div>
      {draft && (
        <MemoEditor
          key={draft.id}
          fight={fight}
          mark={draft}
          screen={screen.current!}
          fill={fill}
          finish={p.finishEdit}
          onMemoChange={onMemoChange}
        />
      )}
      <div className="scrubber">
        {fight.replay !== null && (
          <span
            className="seam"
            title="본 녹화 시작"
            style={{ left: (fight.replay / fight.duration) * 100 + '%' }}
          />
        )}
        <div className="track-fill" style={{ width: (p.time / fight.duration) * 100 + '%' }} />
        {a !== null && (
          <div
            className="loop-range"
            style={{
              left: (a / fight.duration) * 100 + '%',
              width: (((b ?? a) - a) / fight.duration) * 100 + '%',
            }}
          />
        )}
        <input
          type="range"
          aria-label="영상 탐색"
          min={0}
          max={fight.duration}
          step="1"
          value={p.time}
          onChange={(e) => p.jump(+e.target.value)}
        />
      </div>
      <div className="transport">
        <span className="readout mono">
          <b>
            {stamp(p.time)}
            <small>.{String(p.time % 1000).padStart(3, '0')}</small>
          </b>
          <i>/</i>
          <span className="total">{stamp(fight.duration)}</span>
        </span>
        <div className="play-buttons">
          <button
            className="five"
            aria-label="5초 뒤로"
            title="5초 뒤로 (←)"
            onClick={() => p.jump(p.time - 5000)}
          >
            <RotateCcw size={19} />
            <span>5</span>
          </button>
          <Icon icon={StepBack} label="이전 프레임 (,)" action={() => p.step(-1)} />
          <button
            className="play"
            aria-label={p.playing ? '일시 정지' : '재생'}
            title="재생 / 일시 정지 (Space)"
            onClick={p.toggle}
          >
            {p.playing ? (
              <Pause size={18} fill="currentColor" />
            ) : (
              <Play size={18} fill="currentColor" />
            )}
          </button>
          <Icon icon={StepForward} label="다음 프레임 (.)" action={() => p.step(1)} />
          <button
            className="five"
            aria-label="5초 앞으로"
            title="5초 앞으로 (→)"
            onClick={() => p.jump(p.time + 5000)}
          >
            <RotateCw size={19} />
            <span>5</span>
          </button>
        </div>
        <div className="player-options">
          <div
            className={'loop' + (a !== null ? ' enabled' : '')}
            title={
              a !== null
                ? stamp(a, true) + ' – ' + (b !== null ? stamp(b, true) : '구간 끝을 선택하세요')
                : '구간 반복'
            }
          >
            <Icon
              icon={Repeat2}
              size={16}
              label={a !== null ? '반복 종료 (R)' : '현재 시점 앞뒤 5초 반복 (R)'}
              action={repeat}
            />
            <button
              aria-label="반복 시작점"
              title="반복 시작점 (I)"
              className={a !== null ? 'active' : ''}
              onClick={() => p.mark(false)}
            >
              A
            </button>
            <button
              aria-label="반복 종료점"
              title="반복 종료점 (O)"
              disabled={a === null || p.time <= a}
              className={b !== null ? 'active' : ''}
              onClick={() => p.mark(true)}
            >
              B
            </button>
          </div>
          <div className="levels">
            <Volume value={p.game} onChange={p.setGame} />
            {fight.tracks > 1 && <Volume mic value={p.level} onChange={p.setLevel} />}
          </div>
          <label className="speed">
            <select aria-label="재생 속도" value={p.rate} onChange={(e) => p.setRate(+e.target.value)}>
              {[0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3].map((x) => (
                <option key={x} value={x}>
                  {x}×
                </option>
              ))}
            </select>
            <ChevronDown size={12} />
          </label>
          <Icon
            label={fill ? '원본 전체 보기' : '16:9로 채우기'}
            icon={fill ? Scaling : Crop}
            action={changeFit}
            active={fill}
            size={17}
          />
          <Icon
            label={p.full ? '전체 화면 종료' : '전체 화면'}
            icon={p.full ? Minimize : Maximize}
            action={fullscreen}
            size={17}
          />
        </div>
      </div>
    </div>
  )
}
