import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AudioLines,
  ChevronRight,
  Clapperboard,
  Database,
  FileText,
  LayoutGrid,
  PanelRightClose,
  PanelRightOpen,
  RefreshCw,
  Settings,
  SlidersHorizontal,
  Star,
  UserRound,
} from 'lucide-react'
import {
  api,
  filterEvents,
  groupTracks,
  upperBound,
  local,
  title,
  type Bookmark,
  type Detail,
  type Fight,
  type Status,
} from './model'
import { Dialogs, type Modal } from './Dialogs'
import { Panel } from './Panel'
import { Library } from './Library'
import { Player, usePlayback } from './Player'
import { Timeline } from './Timeline'
import { Icon } from './controls'
import logo from './mark.svg'

interface ReviewProps {
  fight: Fight
  detail: Detail
  sidebar: boolean
  show: (modal: Modal) => void
  modalOpen: boolean
  onMemoChange: (change: Bookmark | string | null) => void
  recording: boolean
}
function Review({ fight: f, detail, sidebar, show, modalOpen, onMemoChange, recording }: ReviewProps) {
  const p = usePlayback(f, detail.bookmarks)
  const [pilot, setPilot] = useState('')
  const tracks = useMemo(() => groupTracks(detail.speech), [detail.speech])
  const active = tracks.flatMap((track) => {
    const s = track[upperBound(track, p.time, (s) => s.start_ms) - 1]
    return s && s.end_ms > p.time ? [s] : []
  })
  const analysis = useMemo(() => filterEvents(detail.events, pilot), [detail.events, pilot])
  function repeat() {
    if (p.loop[0] !== null) {
      p.setLoop([null, null])
      return
    }
    const start = Math.max(0, p.time - 5000),
      end = Math.min(f.duration, p.time + 5000)
    p.setLoop([start, end])
    p.jump(start)
    if (!p.playing) p.toggle()
  }
  const keys = useRef<(e: KeyboardEvent) => void>(() => {})
  keys.current = (e) => {
    if (
      modalOpen ||
      p.draft ||
      e.ctrlKey ||
      e.metaKey ||
      e.altKey ||
      (e.target instanceof HTMLElement && e.target.matches('textarea,select,input,[contenteditable]'))
    )
      return
    if (e.target instanceof HTMLButtonElement && e.key === 'Enter') return
    switch (e.key.toLowerCase()) {
      case ' ':
        p.toggle()
        break
      case 'arrowleft':
        p.jump(p.time - (e.shiftKey ? 1000 : 5000))
        break
      case 'arrowright':
        p.jump(p.time + (e.shiftKey ? 1000 : 5000))
        break
      case ',':
        p.step(-1)
        break
      case '.':
        p.step(1)
        break
      case 'r':
        repeat()
        break
      case 'i':
        p.mark(false)
        break
      case 'o':
        p.mark(true)
        break
      case 'b':
        p.editMark()
        break
      case 'escape':
        p.setLoop([null, null])
        break
      default:
        return
    }
    e.preventDefault()
  }
  useEffect(() => {
    const handler = (e: KeyboardEvent) => keys.current(e)
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [])
  return (
    <main className={'review' + (sidebar ? ' with-sidebar' : '')}>
      <div className="workspace">
        <Player fight={f} p={p} active={active} repeat={repeat} onMemoChange={onMemoChange} />
        <Panel
          detail={detail}
          events={analysis}
          pilot={pilot}
          time={p.time}
          jump={p.jump}
          selectMark={p.selectMark}
          editMark={p.editMark}
          showSettings={() => show({ kind: 'settings' })}
        />
      </div>
      <Timeline
        fight={f}
        events={analysis}
        pilot={pilot}
        setPilot={setPilot}
        detail={detail}
        time={p.time}
        loop={p.loop}
        jump={p.jump}
        selectMark={p.selectMark}
        playing={p.playing}
        editMark={p.editMark}
        recording={recording}
      />
    </main>
  )
}

export function App() {
  const [fights, setFights] = useState<Fight[] | null>(null)
  const [detail, setDetail] = useState<{ id: number; value: Detail } | null>(null)
  const [status, setStatus] = useState<Status | null>(null)
  const [connected, setConnected] = useState(true)
  const [route, setRoute] = useState(location.hash)
  const [modal, show] = useState<Modal | null>(null)
  const [error, setError] = useState('')
  const [revision, reload] = useState(0)
  const refresh = useCallback(() => reload((x) => x + 1), [])
  const library = route === '#library'
  const id = Number(route.slice(1))
  const f =
    fights?.find((item) => item.id === id) ??
    fights?.find((item) => item.id === Number(sessionStorage.getItem('fight'))) ??
    fights?.[0]
  const [sidebar, setSidebar] = useState(() => localStorage.getItem('review-sidebar') !== 'off')
  const when = f ? local(f.trigger ?? f.start) : null
  const plugin = status?.plugin
  function open(item: Fight) {
    location.hash = String(item.id)
  }
  function changeMemo(change: Bookmark | string | null) {
    if (typeof change === 'string') return setError(change)
    if (!change) return refresh()
    setDetail((current) => {
      if (!current || current.id !== f?.id) return current
      const { value } = current
      const bookmarks = value.bookmarks.filter((m) => m.id !== change.id)
      bookmarks.push(change)
      bookmarks.sort((a, b) => a.ms - b.ms || a.id - b.id)
      return { ...current, value: { ...value, bookmarks } }
    })
  }
  useEffect(() => {
    const hash = () => setRoute(location.hash)
    window.addEventListener('hashchange', hash)
    const sse = new EventSource('/api/stream')
    let current: number | undefined
    let reconnecting = false
    sse.onmessage = (e) => {
      const data: Status = JSON.parse(e.data)
      setStatus(data)
      setConnected(true)
      // Revisions restart at zero with the service. The new library can
      // differ even when the first revision after a reconnect is identical.
      if (reconnecting || (current !== undefined && current !== data.revision)) refresh()
      reconnecting = false
      current = data.revision
    }
    sse.onerror = () => {
      reconnecting = true
      setConnected(false)
    }
    return () => {
      sse.close()
      window.removeEventListener('hashchange', hash)
    }
  }, [refresh])
  useEffect(() => {
    let active = true
    api<Fight[]>('fights')
      .then((items) => {
        if (active) setFights(items)
      })
      .catch((e) => {
        if (active) setError(e.message)
      })
    return () => {
      active = false
    }
  }, [revision])
  useEffect(() => {
    if (!f || library) return
    sessionStorage.setItem('fight', String(f.id))
    let active = true
    api<Detail>('fights/' + f.id)
      .then((value) => {
        if (active) setDetail({ id: f.id, value })
      })
      .catch((e) => {
        if (active) setError(e.message)
      })
    return () => {
      active = false
    }
  }, [f?.id, library, revision])
  async function star(item: Fight) {
    try {
      await api('fights/' + item.id, 'PATCH', { favorite: !item.favorite })
      refresh()
    } catch (e) {
      setError((e as Error).message)
    }
  }
  async function scan() {
    try {
      await api('scan', 'POST')
      refresh()
    } catch (e) {
      setError((e as Error).message)
    }
  }
  const linkLabel = !connected
    ? '서버 재연결 중'
    : plugin?.error
      ? 'Legcord 오류'
      : !plugin?.ready
        ? 'Legcord 대기'
        : plugin.channel
          ? '발화 연동 중'
          : 'Legcord 연결'
  return (
    <>
      <header>
        <div className="topbar">
          <a href="#library" className="brand" aria-label="EVE Replay 라이브러리">
            <img alt="" src={logo} />
            <strong>EVE</strong>
            <span>REPLAY</span>
          </a>
          <nav>
            <a
              href="#library"
              className={library ? 'active' : ''}
              title="전투 라이브러리"
              aria-label="라이브러리"
            >
              <LayoutGrid size={16} />
              <span>라이브러리</span>
            </a>
            {library && f && (
              <a href={'#' + f.id}>
                <Clapperboard size={16} />
                전투 복기
              </a>
            )}
          </nav>
          {!library && f && when && (
            <>
              <ChevronRight className="crumb" size={15} />
              <div className="title-main">
                <h1 title={f.system ? '최근 Gamelog 목적지 · ' + f.filename : f.filename}>{title(f)}</h1>
                <Icon
                  icon={Star}
                  label={f.favorite ? '즐겨찾기 해제' : '즐겨찾기 추가'}
                  active={f.favorite}
                  action={() => star(f)}
                  className="star"
                  size={17}
                />
              </div>
              <span className="meta">
                <time>
                  {when.date} <b>{when.time}</b> KST
                </time>
              </span>
              {f.characters.length > 0 && (
                <span className="meta pilot" title={f.characters.join(', ')}>
                  <UserRound size={13} />
                  <b>{f.characters.join(', ')}</b>
                </span>
              )}
            </>
          )}
          <div className="spacer" />
          {status?.recording && <span className="rec">● REC</span>}
          {status?.activity && (
            <span className="activity" title={status.activity}>
              색인 중
            </span>
          )}
          <button
            className={
              'connection' + (!connected || plugin?.error ? ' bad' : plugin?.ready ? ' live' : '')
            }
            aria-label={linkLabel}
            title={linkLabel}
            onClick={() => show({ kind: 'settings' })}
          >
            <AudioLines size={16} />
            <span>{linkLabel}</span>
            <i />
          </button>
          {!library && f && (
            <div className="title-actions">
              <button
                className={'btn sync-btn' + (f.offset ? ' on' : '')}
                onClick={() => show({ kind: 'sync', fight: f })}
                title="시간 동기화"
                aria-label="동기화"
              >
                <SlidersHorizontal size={15} />
                <span>
                  동기화{f.offset ? ' ' + (f.offset > 0 ? '+' : '') + f.offset / 1000 + 's' : ''}
                </span>
              </button>
              <button
                className={'btn note-btn' + (f.note ? ' on' : '')}
                onClick={() => show({ kind: 'note', fight: f })}
                title={f.note || '복기 메모'}
                aria-label="복기 메모"
              >
                <FileText size={15} />
                <span>복기 메모</span>
              </button>
            </div>
          )}
          {library && f && <Icon icon={RefreshCw} label="다시 검색" action={scan} />}
          <Icon
            label="연결 및 설정"
            icon={Settings}
            action={() => show({ kind: 'settings' })}
            className="settings"
            size={17}
          />
          {!library && f && (
            <Icon
              label={sidebar ? '사이드바 접기' : '사이드바 펼치기'}
              className="sidebar-toggle"
              icon={sidebar ? PanelRightClose : PanelRightOpen}
              action={() => {
                localStorage.setItem('review-sidebar', sidebar ? 'off' : 'on')
                setSidebar(!sidebar)
              }}
            />
          )}
        </div>
      </header>
      {error && (
        <div className="alert" role="alert">
          {error}
          <button
            className="text-action"
            onClick={() => {
              setError('')
              refresh()
            }}
          >
            다시 시도
          </button>
        </div>
      )}
      {status?.errors.length ? (
        <div className="alert" role="alert" title={status.errors.join('\n')}>
          {status.errors[0]}
        </div>
      ) : null}
      {!fights ? (
        <div className="empty main-empty">전투 라이브러리 불러오는 중…</div>
      ) : !f ? (
        <div className="empty main-empty">
          <Database size={28} />
          <strong>{status?.activity ? '녹화 분석 중' : '등록된 전투 영상이 없습니다'}</strong>
          <span>Fight Recorder가 병합을 끝내면 이곳에 영상이 표시됩니다.</span>
          <button className="btn" onClick={scan}>
            <RefreshCw size={15} />
            다시 검색
          </button>
        </div>
      ) : library ? (
        <Library
          fights={fights}
          open={open}
          star={star}
          note={(fight) => show({ kind: 'note', fight })}
        />
      ) : detail?.id === f.id ? (
        <Review
          key={f.media_key}
          fight={f}
          sidebar={sidebar}
          recording={!!status?.recording}
          detail={detail.value}
          modalOpen={!!modal}
          onMemoChange={changeMemo}
          show={show}
        />
      ) : (
        <div className="empty main-empty">전투 기록 불러오는 중…</div>
      )}
      {modal && <Dialogs modal={modal} status={status} close={() => show(null)} refresh={refresh} />}
    </>
  )
}
