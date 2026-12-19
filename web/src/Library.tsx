import { useMemo, useState } from 'react'
import {
  ArrowDownLeft,
  ArrowUpRight,
  AudioLines,
  StickyNote,
  CalendarDays,
  ChevronRight,
  FileText,
  Filter,
  Play,
  Search,
  Star,
  UserRound,
  X,
} from 'lucide-react'
import { local, media, number, stamp, title, type Fight } from './model'
import { Choice, Icon } from './controls'

interface Props {
  fights: Fight[]
  open: (f: Fight) => void
  star: (f: Fight) => void
  note: (f: Fight) => void
}
export function Library({ fights, open, star, note }: Props) {
  const [query, setQuery] = useState('')
  const [onlyStars, setOnlyStars] = useState(false)
  const [filter, setFilter] = useState('')
  const [character, setCharacter] = useState('')
  const characters = useMemo(() => [...new Set(fights.flatMap((f) => f.characters))], [fights])
  const groups = new Map<string, Fight[]>()
  const search = query.trim().toLowerCase().split(/\s+/)
  let total = 0
  for (const f of fights) {
    const date = local(f.trigger ?? f.start)
    const contents = [f.filename, title(f), date.date, date.time, f.note, ...f.pilots]
      .join(' ')
      .toLowerCase()
    if (
      (onlyStars && !f.favorite) ||
      (character && !f.characters.includes(character)) ||
      !search.every((token) => contents.includes(token)) ||
      (filter === 'voice' && !f.speech_count) ||
      (filter === 'book' && !f.bookmark_count) ||
      (filter === 'note' && !f.note.trim()) ||
      (filter === 'damage' && !f.taken)
    )
      continue
    if (!groups.has(date.date)) groups.set(date.date, [])
    groups.get(date.date)!.push(f)
    total++
  }
  return (
    <div className="library">
      <div className="library-title">
        <h1>
          전투 라이브러리 <b>{total}</b>
        </h1>
        <div className="toolbar">
          <label className="search">
            <Search size={16} />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="시스템, Pilot, 날짜, 복기 메모 검색"
              aria-label="전투 검색"
            />
            {query && <Icon icon={X} label="검색어 지우기" action={() => setQuery('')} />}
          </label>
          <Choice label="캐릭터" value={character} icon={UserRound} onChange={setCharacter}>
            <option value="">모든 캐릭터</option>
            {characters.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </Choice>
          <Choice label="목록 필터" value={filter} onChange={setFilter} icon={Filter}>
            <option value="">전체 전투</option>
            <option value="voice">발화 기록 있음</option>
            <option value="damage">피해 받음</option>
            <option value="book">메모 있음</option>
            <option value="note">복기 메모 있음</option>
          </Choice>
          <button
            className={'btn star-toggle' + (onlyStars ? ' on' : '')}
            onClick={() => setOnlyStars(!onlyStars)}
          >
            <Star size={15} fill={onlyStars ? 'currentColor' : 'none'} />
            즐겨찾기
          </button>
        </div>
      </div>
      {!total && (
        <div className="empty">
          <Search size={24} />
          검색 조건에 맞는 전투가 없습니다.
        </div>
      )}
      {[...groups].map(([day, entries]) => (
        <section key={day} className="date-group">
          <h2>
            <CalendarDays size={15} />
            {day}
            <span>{entries.length}개</span>
          </h2>
          <div className="library-columns">
            <span>녹화 영상</span>
            <span>시스템 / 녹화 시각</span>
            <span>캐릭터 / 관련 Pilot</span>
            <span>Damage Dealt</span>
            <span>Damage Taken</span>
            <span>기록</span>
          </div>
          {entries.map((f) => {
            const others = f.pilots.filter((p) => !f.characters.includes(p))
            return (
              <article key={f.id} className="library-entry">
                <button
                  className="entry-open"
                  onClick={() => open(f)}
                  aria-label={title(f) + ' ' + local(f.trigger ?? f.start).time + ' 복기 열기'}
                >
                  <span className="preview">
                    <img alt="" loading="lazy" src={media(f, 'thumb.jpg')} />
                    <time>{stamp(f.duration)}</time>
                    <Play size={22} fill="currentColor" />
                  </span>
                  <span className="entry-name">
                    <strong>{title(f)}</strong>
                    <time>{local(f.trigger ?? f.start).time} KST</time>
                    <span>
                      교전 {f.first_ms === null ? '기록 없음' : stamp((f.last_ms ?? 0) - f.first_ms)}
                    </span>
                  </span>
                  <span className="entry-people">
                    <b>{f.characters.join(', ') || '캐릭터 기록 없음'}</b>
                    <span title={others.join(', ')}>
                      {others.slice(0, 3).join(', ') || '–'}
                      {others.length > 3 ? '  +' + (others.length - 3) : ''}
                    </span>
                    {f.note && <i>{f.note}</i>}
                  </span>
                  <span className="entry-stat dealt">
                    <ArrowUpRight size={14} />
                    {number(f.dealt)}
                  </span>
                  <span className="entry-stat taken">
                    <ArrowDownLeft size={14} />
                    {number(f.taken)}
                  </span>
                  <span className="entry-records">
                    <span title="메모">
                      <StickyNote size={13} />
                      {f.bookmark_count || '–'}
                    </span>
                    <span>
                      <AudioLines size={13} />
                      {f.speech_count || '–'}
                    </span>
                  </span>
                </button>
                <div className="row-actions">
                  <Icon
                    icon={Star}
                    className="star"
                    label={f.favorite ? '즐겨찾기 해제' : '즐겨찾기 추가'}
                    active={f.favorite}
                    action={() => star(f)}
                  />
                  <Icon icon={FileText} label="복기 메모" active={!!f.note} action={() => note(f)} />
                  <Icon icon={ChevronRight} label="영상 열기" action={() => open(f)} />
                </div>
              </article>
            )
          })}
        </section>
      ))}
    </div>
  )
}
