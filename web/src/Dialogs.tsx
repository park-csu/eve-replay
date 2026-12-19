import { useState, type FormEvent } from 'react'
import { Check, Minus, Plus, Trash2 } from 'lucide-react'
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
}

export function Dialogs({ modal, status, close, refresh }: Props) {
  const mark = modal.kind === 'mark' ? modal.mark : undefined
  const [offset, setOffset] = useState(
    String(modal.kind === 'sync' ? Math.round(modal.fight.offset / 1000) : 0),
  )
  const [note, setNote] = useState(modal.kind === 'note' ? modal.fight.note : (mark?.note ?? ''))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [deleting, setDeleting] = useState(false)
  if (modal.kind === 'settings') {
    const plugin = status?.plugin
    return (
      <Dialog title="연결 및 설정" close={close}>
        <div className="setting-row">
          <b>Legcord</b>
          <span className={plugin?.ready ? 'good' : 'muted'}>
            {plugin?.error || (plugin?.ready ? '연결됨' : plugin?.connected ? '초기화 중' : '연결 안 됨')}
          </span>
        </div>
        <div className="setting-row">
          <b>현재 발화자</b>
          <span>{plugin?.count ?? 0}명</span>
        </div>
      </Dialog>
    )
  }
  const f = modal.fight
  const when = local(f.trigger ?? f.start)
  const heading =
    modal.kind === 'note'
      ? '복기 메모'
      : modal.kind === 'sync'
        ? '시간 동기화'
        : mark
          ? '북마크 편집'
          : '북마크 추가'
  async function request(url: string, method: string, body?: unknown) {
    setBusy(true)
    setError('')
    try {
      await api(url, method, body)
      refresh()
      close()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const endpoint = 'fights/' + f.id
  function submit(e: FormEvent) {
    e.preventDefault()
    if (modal.kind === 'mark')
      void request(endpoint + '/bookmarks' + (mark ? '/' + mark.id : ''), mark ? 'PATCH' : 'POST', {
        ms: modal.ms,
        note,
      })
    if (modal.kind === 'sync') void request(endpoint, 'PATCH', { offset: Number(offset) * 1000 })
    if (modal.kind === 'note') void request(endpoint, 'PATCH', { note })
  }
  function adjust(delta: number) {
    setOffset(String(clamp(Math.round(Number(offset)) + delta, -300, 300)))
  }
  return (
    <Dialog title={heading} close={close}>
      <form onSubmit={submit}>
        <div className="modal-context">
          <b>{title(f)}</b>
          <time>
            {when.date} · {when.time} KST
          </time>
        </div>
        {modal.kind === 'sync' ? (
          <>
            <p>
              영상 시작 {new Date(f.start).toISOString().slice(11, 19)} UTC
              {f.replay !== null && ' · 리플레이 ' + Math.round(f.replay / 1000) + '초'}
            </p>
            <h3>Gamelog 오프셋 (초)</h3>
            <p>음수는 로그를 앞당기고 양수는 늦춥니다. 1초 단위로 조절하세요.</p>
            <div className="adjust">
              <Icon label="1초 앞당기기" icon={Minus} action={() => adjust(-1)} />
              <input
                type="number"
                min="-300"
                max="300"
                step="1"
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
      {error && (
        <p role="alert" className="danger">
          {error}
        </p>
      )}
    </Dialog>
  )
}
