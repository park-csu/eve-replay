import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
} from 'react'
import { createPortal } from 'react-dom'
import {
  Check,
  Circle,
  Copy,
  Download,
  Ellipse,
  Eraser,
  MoveUpRight,
  Pencil,
  RectangleHorizontal,
  Redo2,
  Slash,
  Trash2,
  Type,
  Undo2,
} from 'lucide-react'
import {
  api,
  clamp,
  memoLabel,
  stamp,
  type Bookmark,
  type Fight,
  type Point,
  type Stroke,
} from './model'
import { defaultStrokeWidth, frameImage, frameRect, hitStroke, paint, width } from './drawing'
import { Icon } from './controls'
import { useAutosave } from './useAutosave'
import './drawing.css'

const tools = [
  ['pen', '자유선', Pencil],
  ['line', '직선', Slash],
  ['arrow', '화살표', MoveUpRight],
  ['circle', '원', Circle],
  ['ellipse', '타원', Ellipse],
  ['rect', '직사각형', RectangleHorizontal],
  ['text', '텍스트', Type],
  ['eraser', '지우개', Eraser],
] as const
const palette = [
  ['빨강', '#ff515e'],
  ['노랑', '#ffda45'],
  ['초록', '#53ed95'],
  ['하늘색', '#43dcff'],
  ['흰색', '#ffffff'],
]
const maxStrokeWidth = 20

interface MemoProps {
  fight: Fight
  mark: Bookmark
  screen: HTMLDivElement
}

function FrameActions({ fight, mark, screen }: MemoProps) {
  const [message, setMessage] = useState('')
  useEffect(() => {
    if (!message) return
    const timer = setTimeout(() => setMessage(''), 2200)
    return () => clearTimeout(timer)
  }, [message])

  async function exportFrame(copy: boolean) {
    try {
      const png = await frameImage(screen)
      if (!png) throw new Error()
      if (copy) {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
        setMessage('이미지 복사 완료')
      } else {
        const link = document.createElement('a')
        link.href = URL.createObjectURL(png)
        link.download =
          fight.filename.replace(/\.\w+$/, '') + ' ' + stamp(mark.ms).replaceAll(':', '-') + '.png'
        link.click()
        setTimeout(() => URL.revokeObjectURL(link.href), 1000)
      }
    } catch {
      setMessage(copy ? '복사할 수 없습니다. PNG로 저장하세요.' : '이미지를 저장할 수 없습니다.')
    }
  }

  return (
    <div className="memo-images">
      <Icon icon={Copy} label="이미지 복사" action={() => exportFrame(true)} />
      <Icon icon={Download} label="PNG 저장" action={() => exportFrame(false)} />
      {message && <span role="status">{message}</span>}
    </div>
  )
}

export function MemoPreview({
  fight,
  mark,
  screen,
  edit,
}: MemoProps & { edit: (mark: Bookmark) => void }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const label = memoLabel(mark)
  useLayoutEffect(() => {
    if (ref.current) paint(ref.current, mark.drawing)
  }, [mark.drawing])
  return (
    <>
      {!!mark.drawing.length && (
        <canvas
          className="memo-layer"
          aria-label="저장한 메모 그림"
          width={width}
          height={Math.round((width * fight.height) / fight.width)}
          ref={ref}
        />
      )}
      <div
        className="memo-caption"
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        <button title={label} onClick={() => edit(mark)}>
          <Pencil size={14} />
          <span>{label}</span>
        </button>
        <FrameActions fight={fight} mark={mark} screen={screen} />
      </div>
    </>
  )
}

interface Props extends MemoProps {
  fill: boolean
  finish: (mark: Bookmark | null) => void
  onMemoChange: (change: Bookmark | string | null) => void
}

export function MemoEditor({ fight, mark, screen, fill, finish, onMemoChange }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const saved = useRef(mark)
  const [hasMemo, setHasMemo] = useState(!!mark.id)
  const [tool, setTool] = useState<Stroke['tool'] | 'eraser'>('pen')
  const [color, setColor] = useState(palette[0][1])
  const [dashed, setDashed] = useState(false)
  const [thickness, setThickness] = useState(defaultStrokeWidth)
  const lineDisabled = tool === 'text' || tool === 'eraser'
  const [note, setNote] = useState(mark.note)
  const [label, setLabel] = useState<{
    point: Point
    left: number
    top: number
    strokes: Stroke[]
  } | null>(null)
  const [history, setHistory] = useState([mark.drawing])
  const [step, setStep] = useState(0)
  const [deleting, setDeleting] = useState(false)
  const [closing, setClosing] = useState(false)
  const drawing = history[step]
  const strokes = label?.strokes ?? drawing
  const edit = useMemo(() => ({ note, drawing: strokes }), [note, strokes])
  const { save, status, error, flush } = useAutosave<typeof edit | null>(
    edit,
    async (next) => {
      const { id, drawing } = saved.current
      const path = 'fights/' + fight.id + '/bookmarks' + (id ? '/' + id : '')
      if (!next) {
        await api(path, 'DELETE')
        onMemoChange(null)
        return
      }
      const changes = drawing === next.drawing ? { note: next.note } : next
      const result = id
        ? await api<Bookmark>(path, 'PATCH', changes)
        : await api<Bookmark>(path, 'POST', { ms: mark.ms, ...next })
      saved.current = { ...result, ...next }
      if (!id) setHasMemo(true)
      onMemoChange(saved.current)
    },
    (message) => {
      if (!canvas.current) onMemoChange(message)
    },
  )
  const height = Math.round((width * fight.height) / fight.width)
  const drag = useRef<{
    id: number
    last: Point
    stroke: Stroke | null
    drawing: Stroke[]
  } | null>(null)

  useLayoutEffect(() => paint(canvas.current!, drawing), [drawing])

  function commit(next: Stroke[]) {
    setHistory([...history.slice(0, step + 1), next])
    setStep(step + 1)
  }

  async function close(action: 'done' | 'escape' | 'delete') {
    setClosing(true)
    if (action === 'delete') save(null)
    else if (error || (action === 'done' && !hasMemo && !status)) save()
    const ok = await flush()
    if (!canvas.current) return
    if (!ok) return setClosing(false)
    finish(action === 'delete' || !saved.current.id ? null : saved.current)
  }

  const key = useEffectEvent((event: KeyboardEvent) => {
    if (drag.current || closing || event.isComposing) return
    if (event.target instanceof Element && event.target.closest('dialog,[popover]')) return
    if (event.target instanceof HTMLInputElement && event.target.type === 'text') return
    if (event.key === 'Escape') {
      event.preventDefault()
      void close('escape')
      return
    }
    if (event.target instanceof HTMLTextAreaElement || !(event.ctrlKey || event.metaKey)) return
    const key = event.key.toLowerCase()
    if (key !== 'z' && key !== 'y') return
    event.preventDefault()
    const delta = key === 'y' || event.shiftKey ? 1 : -1
    setStep((n) => clamp(n + delta, 0, history.length - 1))
  })
  useEffect(() => {
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])

  function pointer(e: PointerEvent<HTMLCanvasElement>) {
    const box = e.currentTarget.getBoundingClientRect()
    const { left, top, scale } = frameRect(box, height, fill)
    const x = Math.round((e.clientX - left) / scale)
    const y = Math.round((e.clientY - top) / scale)
    const point: Point = [clamp(x, 0, width), clamp(y, 0, height)]
    return { point, box, scale, inside: x === point[0] && y === point[1] }
  }

  function erase(point: Point, scale: number) {
    const current = drag.current!
    const index = hitStroke(canvas.current!, current.drawing, point, 7 / scale)
    if (index !== -1) {
      current.drawing = current.drawing.filter((_, i) => i !== index)
      paint(canvas.current!, current.drawing)
    }
  }

  function down(e: PointerEvent<HTMLCanvasElement>) {
    if (e.button !== 0 || drag.current || closing) return
    const { point, box, inside, scale } = pointer(e)
    if (!inside) return
    e.preventDefault()
    e.currentTarget.focus({ preventScroll: true })
    if (label) return
    if (tool === 'text') {
      setLabel({
        point,
        strokes: drawing,
        left: Math.min(e.clientX - box.left, box.width - 220),
        top: Math.min(e.clientY - box.top, box.height - 44),
      })
      return
    }
    e.currentTarget.setPointerCapture(e.pointerId)
    const stroke = tool === 'eraser' ? null : { tool, points: [point], dashed, color, width: thickness }
    drag.current = { id: e.pointerId, last: point, stroke, drawing }
    if (stroke) paint(e.currentTarget, [...drawing, stroke])
    else erase(point, scale)
  }

  function move(e: PointerEvent<HTMLCanvasElement>) {
    const current = drag.current
    if (!current || current.id !== e.pointerId) return
    const { point, scale } = pointer(e)
    const [x, y] = current.last
    if (point[0] === x && point[1] === y) return
    const { stroke } = current
    if (stroke) {
      if (stroke.tool === 'pen') stroke.points.push(point)
      else stroke.points[1] = point
      paint(e.currentTarget, [...drawing, stroke])
    } else {
      const dx = point[0] - x,
        dy = point[1] - y
      const steps = Math.ceil((Math.hypot(dx, dy) * scale) / 7)
      for (let i = 1; i <= steps; i++) erase([x + (dx * i) / steps, y + (dy * i) / steps], scale)
    }
    current.last = point
  }

  function up(e: PointerEvent<HTMLCanvasElement>) {
    const current = drag.current
    if (!current || current.id !== e.pointerId) return
    move(e)
    drag.current = null
    const { stroke } = current
    if (stroke && (stroke.tool === 'pen' || stroke.points.length > 1)) commit([...drawing, stroke])
    else if (current.drawing !== drawing) commit(current.drawing)
    else paint(e.currentTarget, drawing)
  }

  return (
    <div className="memo-editor" inert={closing}>
      {createPortal(
        <>
          <canvas
            ref={canvas}
            width={width}
            height={height}
            tabIndex={-1}
            className="memo-layer editing"
            aria-label="영상 위에 그리기"
            data-tool={tool}
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onLostPointerCapture={(e) => {
              if (drag.current?.id !== e.pointerId) return
              drag.current = null
              paint(e.currentTarget, drawing)
            }}
          />
          {label && (
            <input
              className="memo-label"
              aria-label="그림 텍스트"
              placeholder="텍스트 입력"
              autoFocus
              style={{ left: label.left, top: label.top, color }}
              onChange={(e) => {
                const text = e.target.value.trim()
                const strokes: Stroke[] = text
                  ? [...drawing, { tool: 'text', color, dashed: false, points: [label.point], text }]
                  : drawing
                setLabel({ ...label, strokes })
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return
                if (e.key === 'Escape') {
                  e.stopPropagation()
                  setLabel(null)
                }
                if (e.key === 'Enter') e.currentTarget.blur()
              }}
              onBlur={() => {
                if (label.strokes !== drawing) commit(label.strokes)
                setLabel(null)
              }}
            />
          )}
          {error && (
            <span className="video-error" role="alert">
              {error}
            </span>
          )}
        </>,
        screen,
      )}
      <div className="memo-tools" role="group" aria-label="그리기 도구">
        {tools.map(([id, name, Glyph]) => (
          <button
            type="button"
            key={id}
            className="icon"
            title={name}
            aria-label={name}
            aria-pressed={tool === id}
            onClick={() => setTool(id)}
          >
            <Glyph size={17} />
          </button>
        ))}
      </div>
      <div className="memo-stroke" role="group" aria-label="선 스타일">
        {[false, true].map((dash) => (
          <button
            type="button"
            key={String(dash)}
            className="icon"
            aria-pressed={dashed === dash}
            disabled={lineDisabled}
            onClick={() => setDashed(dash)}
          >
            {dash ? '점선' : '실선'}
            <svg width="20" height="4" aria-hidden>
              <path
                d="M0 2H20"
                stroke="currentColor"
                strokeWidth="2"
                strokeDasharray={dash ? '4 3' : undefined}
              />
            </svg>
          </button>
        ))}
        <label title="선 두께">
          두께
          <input
            type="range"
            aria-label="선 두께"
            min={1}
            max={maxStrokeWidth}
            value={thickness}
            disabled={lineDisabled}
            onChange={(e) => setThickness(e.target.valueAsNumber)}
            style={{ '--range': ((thickness - 1) / (maxStrokeWidth - 1)) * 100 + '%' } as CSSProperties}
          />
          <output>{thickness}</output>
        </label>
      </div>
      <div className="memo-palette" role="group" aria-label="색상">
        {palette.map(([name, value]) => (
          <button
            type="button"
            key={value}
            title={name}
            aria-label={name}
            aria-pressed={color === value}
            onClick={() => setColor(value)}
          >
            <span style={{ background: value }}>
              {color === value && <Check size={12} strokeWidth={3} />}
            </span>
          </button>
        ))}
      </div>
      <div className="memo-history">
        <Icon icon={Undo2} label="실행 취소" disabled={!step} action={() => setStep(step - 1)} />
        <Icon
          icon={Redo2}
          label="다시 실행"
          disabled={step === history.length - 1}
          action={() => setStep(step + 1)}
        />
      </div>
      <FrameActions fight={fight} mark={mark} screen={screen} />
      <div className="memo-actions">
        <time>{stamp(mark.ms)}</time>
        <textarea
          aria-label="메모 내용"
          rows={Math.min(4, note.split('\n').length)}
          maxLength={8000}
          placeholder="메모 (선택)"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        <small role="status" className={error ? 'danger' : 'muted'}>
          {status}
        </small>
        {hasMemo &&
          (deleting ? (
            <button className="text-action danger" onClick={() => close('delete')}>
              삭제 확인
            </button>
          ) : (
            <Icon icon={Trash2} label="메모 삭제" action={() => setDeleting(true)} />
          ))}
        <button className="btn primary" onClick={() => close('done')}>
          완료
        </button>
      </div>
    </div>
  )
}
