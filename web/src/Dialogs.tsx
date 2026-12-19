import { useState, type FormEvent } from 'react'
import { Check, Minus, Plus, RefreshCw, Trash2, X } from 'lucide-react'
import { api, clamp, local, stamp, title, type Bookmark, type Fight, type Status } from './model'
import { Dialog, Icon } from './controls'

export type Modal =
  | { kind: 'settings' }
  | { kind: 'sync' | 'note'; fight: Fight }
  | { kind: 'mark'; fight: Fight; ms: number; mark?: Bookmark }

interface Props {
  modal: Modal
  status: Status | null
  close: () => void
  refresh: () => void
  rescan: () => void
}

const anchors: Record<string, string> = {
  'obs-stop': 'OBS 종료 요청 시각',
  'obs-close': 'OBS 파일 닫힘 시각',
  'main-mtime': '본 녹화 수정 시각',
  filename: '파일 이름 시각',
  'fight-mtime': '병합본 수정 시각',
}

function Settings({
  status,
  action,
  rescan,
}: {
  status: Status | null
  action: (url: string, method: string) => void
  rescan: () => void
}) {
  const [input, setInput] = useState('')
  const [approved, setApproved] = useState('')
  const plugin = status?.plugin
  const channel = input.trim() || plugin?.channel || ''
  const allowed = plugin?.allowed.includes(channel)
  const agreed = !!channel && approved === channel
  return (
    <>
      <div className="setting-row">
        <b>Legcord · Shelter</b>
        <span className={plugin?.ready ? 'good' : 'muted'}>
          {plugin?.connected ? (plugin.ready ? '연결됨' : '초기화 중') : '연결 안 됨'}
        </span>
      </div>
      <p>
        {plugin?.error ||
          (!plugin?.connected
            ? 'Legcord의 EVE Replay 플러그인을 활성화하고 앱을 다시 시작하세요.'
            : !plugin.channel
              ? '현재 참여 중인 음성 채널이 없습니다.'
              : plugin.allowed.includes(plugin.channel)
                ? '동의한 채널입니다. 현재 발화자 ' + plugin.count + '명'
                : '허용하지 않은 채널의 발화 정보는 수집하지 않습니다.')}
      </p>
      <h3>동의한 음성 채널</h3>
      <label className="field">
        채널 ID
        <input
          inputMode="numeric"
          value={input}
          onChange={(e) => {
            setInput(e.target.value)
            setApproved('')
          }}
          placeholder={plugin?.channel ? '현재 채널 · ' + plugin.channel : 'Discord 채널 ID'}
        />
      </label>
      <label className="confirm">
        <input
          type="checkbox"
          checked={agreed}
          disabled={!channel || allowed}
          onChange={(e) => setApproved(e.target.checked ? channel : '')}
        />
        이 채널의 참여자가 녹화와 발화자 기록에 동의했습니다.
      </label>
      <button
        className="btn primary"
        disabled={!agreed || !/^[0-9]{5,22}$/.test(channel) || allowed}
        onClick={() => {
          action('consent/' + channel, 'PUT')
          setInput('')
          setApproved('')
        }}
      >
        <Plus size={15} />
        {!input && plugin?.channel ? '현재 채널 허용' : '채널 허용'}
      </button>
      <div className="permitted">
        {plugin?.allowed.map((ch) => (
          <div key={ch} className="setting-row">
            <code>
              {ch}
              {ch === plugin.channel ? ' · 현재 채널' : ''}
            </code>
            <button className="text-action danger" onClick={() => action('consent/' + ch, 'DELETE')}>
              <X size={13} />
              허용 해제
            </button>
          </div>
        ))}
      </div>
      <p>
        녹음 없이 표시 이름과 발화 구간만 기록합니다. 영상에 포함되지 않은 발화는 메모리에서 만료됩니다.
      </p>
      <hr />
      <div className="setting-row">
        <b>Fight Recorder</b>
        <span>{status?.recording ? '녹화 중' : status?.activity ? '색인 중' : '대기 중'}</span>
      </div>
      <div className="setting-row">
        <span className="muted">최근 확인 {status?.scan ? local(status.scan).time + ' KST' : '–'}</span>
        <button className="text-action" onClick={rescan}>
          <RefreshCw size={13} />
          다시 검색
        </button>
      </div>
      {status?.errors.map((error, i) => (
        <p className="danger" key={i}>
          {error}
        </p>
      ))}
      <hr />
      <div className="setting-row">
        <b>Tailscale</b>
        <span>{status?.tail ? '본인 계정 기기만 허용' : '로컬 전용'}</span>
      </div>
      {status?.tail && <code className="tail-url">{status.tail}</code>}
      {status?.tail_error && <p className="danger">{status.tail_error}</p>}
      {status?.clock_notice && (
        <p>시스템 시간 변경을 감지했습니다. 해당 녹화의 로그 위치를 확인하세요.</p>
      )}
    </>
  )
}

export function Dialogs({ modal, status, close, refresh, rescan }: Props) {
  const f = 'fight' in modal ? modal.fight : null
  const mark = modal.kind === 'mark' ? modal.mark : undefined
  const [offset, setOffset] = useState(String((f?.offset ?? 0) / 1000))
  const [note, setNote] = useState(modal.kind === 'note' ? modal.fight.note : (mark?.note ?? ''))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const heading =
    modal.kind === 'note'
      ? '복기 메모'
      : modal.kind === 'sync'
        ? '시간 동기화'
        : modal.kind === 'settings'
          ? '연결 및 설정'
          : mark
            ? '북마크 편집'
            : '북마크 추가'
  async function request(url: string, method: string, body?: unknown) {
    setBusy(true)
    setError('')
    try {
      await api(url, method, body)
      refresh()
      if (modal.kind !== 'settings') close()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const endpoint = 'fights/' + f?.id
  function submit(e: FormEvent) {
    e.preventDefault()
    if (modal.kind === 'mark')
      void request(endpoint + '/bookmarks' + (mark ? '/' + mark.id : ''), mark ? 'PATCH' : 'POST', {
        ms: modal.ms,
        note,
      })
    if (modal.kind === 'sync')
      void request(endpoint, 'PATCH', { offset: Math.round(Number(offset) * 1000) })
    if (modal.kind === 'note') void request(endpoint, 'PATCH', { note })
  }
  function adjust(delta: number) {
    setOffset(String(Math.round(clamp(Number(offset) + delta, -300, 300) * 1000) / 1000))
  }
  return (
    <Dialog title={heading} close={close}>
      {modal.kind === 'settings' ? (
        <Settings status={status} action={request} rescan={rescan} />
      ) : (
        f && (
          <form onSubmit={submit}>
            <div className="modal-context">
              <b>{title(f)}</b>
              <time>
                {local(f.trigger ?? f.start).date} · {local(f.trigger ?? f.start).time} KST
              </time>
            </div>
            {modal.kind === 'sync' ? (
              <>
                <dl className="sync-grid">
                  <dt>영상 시작 추정</dt>
                  <dd>{new Date(f.start).toISOString().slice(11, 23)} UTC</dd>
                  <dt>시각 기준</dt>
                  <dd>{anchors[f.method]}</dd>
                  <dt>Replay 병합 길이</dt>
                  <dd>
                    {f.replay !== null
                      ? (f.replay / 1000).toFixed(3) + ' s · ' + (f.verified ? '패킷 일치' : '길이 차이')
                      : '확인 불가'}
                  </dd>
                  <dt>첫 키프레임 대기 추정</dt>
                  <dd>{f.wait !== null ? (f.wait / 1000).toFixed(3) + ' s' : '확인 불가'}</dd>
                  <dt>로그 정밀도</dt>
                  <dd>1초</dd>
                </dl>
                {f.gaps.length > 0 && (
                  <p className="warning">절전 또는 시계 변경 구간 {f.gaps.length}개를 제외했습니다.</p>
                )}
                <p>
                  UTC 시각과 영상 길이로 맞춘 추정치입니다. 실제 오차는 측정되지 않았습니다. 양수는
                  로그를 영상에서 더 늦게 표시합니다.
                </p>
                <h3>Gamelog 오프셋 (초)</h3>
                <div className="adjust">
                  <Icon label="1초 앞당기기" icon={Minus} action={() => adjust(-1)} />
                  <input
                    type="number"
                    min="-300"
                    max="300"
                    step="0.001"
                    required
                    value={offset}
                    aria-label="로그 오프셋 (초)"
                    onChange={(e) => setOffset(e.target.value)}
                  />
                  <Icon label="1초 늦추기" icon={Plus} action={() => adjust(1)} />
                  <button type="button" className="text-action" onClick={() => setOffset('0')}>
                    초기화
                  </button>
                </div>
              </>
            ) : (
              <>
                {modal.kind === 'mark' && <div className="bookmark-time">{stamp(modal.ms, true)}</div>}
                <textarea
                  aria-label={heading}
                  autoFocus
                  value={note}
                  maxLength={8000}
                  onChange={(e) => setNote(e.target.value)}
                  rows={modal.kind === 'mark' ? 3 : 7}
                  placeholder={
                    modal.kind === 'mark'
                      ? '이 시점에 대한 메모 (선택)'
                      : '전투 판단과 다음 교전에서 개선할 점을 기록하세요.'
                  }
                />
              </>
            )}
            <div className="actions">
              {mark && (
                <button
                  className="text-action danger"
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    deleting ? request(endpoint + '/bookmarks/' + mark.id, 'DELETE') : setDeleting(true)
                  }
                >
                  <Trash2 size={14} />
                  {deleting ? '삭제 확인' : '삭제'}
                </button>
              )}
              <div className="spacer" />
              <button type="button" className="btn" onClick={close}>
                취소
              </button>
              <button type="submit" className="btn primary" disabled={busy}>
                <Check size={15} />
                저장
              </button>
            </div>
          </form>
        )
      )}
      {error && (
        <p role="alert" className="danger">
          {error}
        </p>
      )}
    </Dialog>
  )
}
