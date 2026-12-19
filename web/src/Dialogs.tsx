import { useState, type FormEvent } from 'react'
import { Check, Minus, Plus } from 'lucide-react'
import { api, clamp, local, title, type Fight, type Status } from './model'
import { Dialog, Icon } from './controls'
import { useAutosave } from './useAutosave'

export type Modal = { kind: 'settings' } | { kind: 'sync' | 'note'; fight: Fight }

interface Props {
  modal: Modal
  status: Status | null
  close: () => void
  refresh: () => void
}

export function Dialogs({ modal, status, close, refresh }: Props) {
  const [offset, setOffset] = useState(
    String(modal.kind === 'sync' ? Math.round(modal.fight.offset / 1000) : 0),
  )
  const [note, setNote] = useState(modal.kind === 'note' ? modal.fight.note : '')
  const autosave = useAutosave(note, async (note) => {
    if (modal.kind === 'note') await api('fights/' + modal.fight.id, 'PATCH', { note })
  })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  if (modal.kind === 'settings') {
    const plugin = status?.plugin
    return (
      <Dialog title="연결 및 설정" close={close}>
        <div className="setting-row">
          <b>Legcord</b>
          <span className={plugin?.ready ? 'good' : 'muted'}>
            {plugin?.error ||
              (plugin?.ready ? '연결됨' : plugin?.connected ? '초기화 중' : '연결 안 됨')}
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
  const editingNote = modal.kind === 'note'
  const heading = editingNote ? '복기 메모' : '시간 동기화'
  async function finishNote() {
    setBusy(true)
    if (autosave.error) autosave.save()
    if (!(await autosave.flush())) return setBusy(false)
    if (autosave.status) refresh()
    close()
  }
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (editingNote) return finishNote()
    setBusy(true)
    setError('')
    try {
      await api('fights/' + f.id, 'PATCH', { offset: Number(offset) * 1000 })
      refresh()
      close()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  function adjust(delta: number) {
    setOffset(String(clamp(Math.round(Number(offset)) + delta, -300, 300)))
  }
  return (
    <Dialog title={heading} close={editingNote ? finishNote : close}>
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
          <textarea
            aria-label={heading}
            autoFocus
            value={note}
            maxLength={8000}
            readOnly={busy}
            onChange={(e) => setNote(e.target.value)}
            rows={7}
            placeholder="전투 판단과 다음 교전에서 개선할 점을 기록하세요."
          />
        )}
        <div className="actions">
          <div className="spacer" />
          {editingNote ? (
            <small className={autosave.error ? 'danger' : 'muted'} role="status">
              {autosave.status}
            </small>
          ) : (
            <button type="button" className="btn" onClick={close}>
              취소
            </button>
          )}
          <button type="submit" className="btn primary" disabled={busy}>
            <Check size={15} />
            {editingNote ? '완료' : '저장'}
          </button>
        </div>
      </form>
      {(error || autosave.error) && (
        <p role="alert" className="danger">
          {error || autosave.error}
        </p>
      )}
    </Dialog>
  )
}
