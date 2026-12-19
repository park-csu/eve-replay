import { useMemo, useState } from 'react'
import { AudioLines, ChevronRight, MicOff, Pencil, PenTool, Plus, StickyNote } from 'lucide-react'
import {
  groupTracks,
  memoLabel,
  number,
  speakerColor,
  stamp,
  upperBound,
  type Bookmark as Mark,
  type Detail,
  type Combat,
  type Jump,
  type Speech,
} from './model'
import { Choice, Icon } from './controls'
import { CombatFeed } from './CombatFeed'
import { filterKeys } from './combatLog'
import { FollowButton, Rows } from './Rows'

type Tab = 'current' | 'speech' | 'bookmarks'

interface PanelProps {
  events: Combat[]
  pilot: string
  detail: Detail
  time: number
  jump: Jump
  selectMark: (mark: Mark) => void
  editMark: (mark?: Mark) => void
  showSettings: () => void
}

export function Panel({
  events,
  pilot,
  detail,
  time,
  jump,
  selectMark,
  editMark,
  showSettings,
}: PanelProps) {
  const [tab, setTab] = useState<Tab>('current')
  const [selected, setSelected] = useState(filterKeys)
  const [voice, setVoice] = useState('')
  const [follow, setFollow] = useState(true)
  const speakers = useMemo(() => groupTracks(detail.speech), [detail.speech])
  const speech = useMemo(
    () => detail.speech.filter((s) => !voice || s.user_id === voice),
    [detail.speech, voice],
  )
  const current =
    tab === 'speech'
      ? upperBound(speech, time, (s) => s.start_ms) - 1
      : upperBound(detail.bookmarks, time, (b) => b.ms) - 1
  const tabs: [Tab, string, number][] = [
    ['current', '이벤트', 0],
    ['speech', '발화 기록', detail.speech.length],
    ['bookmarks', '메모', detail.bookmarks.length],
  ]
  function change(source: Tab) {
    setTab(source)
    setFollow(true)
  }
  function renderSpeech(s: Speech) {
    const current = s.start_ms <= time && time < s.end_ms
    return (
      <button
        className={'feed-row voice' + (current ? ' on' : '')}
        key={s.id}
        data-ms={s.start_ms}
        onClick={() => jump(s.start_ms)}
        title={s.nickname + ' · ' + stamp(s.start_ms, true) + ' – ' + stamp(s.end_ms, true)}
      >
        <time>{stamp(s.start_ms)}</time>
        <AudioLines size={16} color={speakerColor(s.user_id)} />
        <span className="event-body">
          <strong style={{ color: speakerColor(s.user_id) }}>
            {s.nickname}
            {s.self ? ' (나)' : ''}
          </strong>
          <span>
            {stamp(s.start_ms, true)} – {stamp(s.end_ms, true)}
          </span>
        </span>
        <span className="event-value">{((s.end_ms - s.start_ms) / 1000).toFixed(1)}s</span>
      </button>
    )
  }
  function renderMark(mark: Mark) {
    const label = memoLabel(mark)
    return (
      <div key={mark.id} className={'mark-row' + (time === mark.ms ? ' selected' : '')}>
        <button onClick={() => selectMark(mark)} className="feed-row" title={label}>
          <time>{stamp(mark.ms)}</time>
          {mark.drawing.length ? <PenTool size={15} /> : <StickyNote size={14} />}
          <span className="event-body">
            <strong>{label}</strong>
          </span>
        </button>
        <Icon label="메모 편집" icon={Pencil} action={() => editMark(mark)} />
      </div>
    )
  }
  const followButton = <FollowButton follow={follow} setFollow={setFollow} />
  return (
    <aside className="feed" aria-label="복기 사이드바">
      <div className="tabs">
        {tabs.map(([key, name, total]) => (
          <button
            key={key}
            aria-pressed={key === tab}
            className={key === tab ? 'active' : ''}
            onClick={() => change(key)}
          >
            {name}
            {total > 0 && <small>{number(total)}</small>}
          </button>
        ))}
      </div>
      {tab === 'current' ? (
        <CombatFeed
          selected={selected}
          setSelected={setSelected}
          events={events}
          pilot={pilot}
          time={time}
          jump={jump}
          follow={follow}
          setFollow={setFollow}
        />
      ) : (
        <>
          {tab === 'speech' && speakers.length > 0 ? (
            <div className="filters">
              <Choice
                icon={AudioLines}
                label="발화자 필터"
                value={voice}
                onChange={(v) => {
                  setVoice(v)
                  setFollow(true)
                }}
              >
                <option value="">모든 발화자</option>
                {speakers.map(([s]) => (
                  <option key={s.user_id} value={s.user_id}>
                    {s.nickname}
                  </option>
                ))}
              </Choice>
              {followButton}
            </div>
          ) : tab === 'bookmarks' ? (
            <div className="filters">
              <button className="text-action" onClick={() => editMark()}>
                <Plus size={15} />
                {stamp(time)}에 메모 추가
              </button>
              <div className="spacer" />
              {detail.bookmarks.length > 0 && followButton}
            </div>
          ) : null}
          <Rows
            current={current}
            count={tab === 'speech' ? speech.length : detail.bookmarks.length}
            follow={follow}
            setFollow={setFollow}
            filterKey={tab + voice}
            render={(i) =>
              tab === 'speech' ? renderSpeech(speech[i]) : renderMark(detail.bookmarks[i])
            }
            empty={
              <div className="empty">
                {tab === 'speech' ? (
                  <>
                    <MicOff size={25} />
                    <strong>이 영상에는 발화 기록이 없습니다</strong>
                    <span>Legcord 플러그인이 켜져 있으면 발화 구간이 자동으로 기록됩니다.</span>
                    <button className="text-action" onClick={showSettings}>
                      Legcord 연결 확인 <ChevronRight size={13} />
                    </button>
                  </>
                ) : (
                  <>
                    <StickyNote size={24} />
                    저장된 메모가 없습니다.
                  </>
                )}
              </div>
            }
          />
        </>
      )}
    </aside>
  )
}
