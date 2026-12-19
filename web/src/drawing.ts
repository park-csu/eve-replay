import { clamp, type Point, type Stroke } from './model.ts'

export const width = 1920
export const defaultStrokeWidth = 6
const fontSize = 44

// Match the video's centered object-fit, including letterboxing and cropped edges.
export function frameRect(box: DOMRect, height: number, fill: boolean) {
  const scale = (fill ? Math.max : Math.min)(box.width / width, box.height / height)
  return {
    left: box.left + (box.width - width * scale) / 2,
    top: box.top + (box.height - height * scale) / 2,
    scale,
  }
}

export function frameImage(screen: HTMLElement) {
  const video = screen.querySelector('video')!
  const layer = screen.querySelector('canvas')
  const frame = document.createElement('canvas')
  frame.width = video.videoWidth
  frame.height = video.videoHeight
  const ctx = frame.getContext('2d')!
  ctx.drawImage(video, 0, 0)
  if (layer) {
    ctx.shadowColor = '#000c'
    ctx.shadowBlur = ctx.shadowOffsetY = frame.width / 960
    ctx.drawImage(layer, 0, 0, frame.width, frame.height)
  }
  return new Promise<Blob | null>((resolve) => frame.toBlob(resolve, 'image/png'))
}

function paths({ tool, points, width: thickness = defaultStrokeWidth }: Stroke) {
  const [[x, y], [u, v] = [x, y]] = points
  const dx = u - x,
    dy = v - y
  const line = new Path2D()
  let head: Path2D | undefined
  switch (tool) {
    case 'pen':
      line.moveTo(x, y)
      for (const point of points) line.lineTo(...point)
      break
    case 'circle':
      line.arc(x, y, Math.hypot(dx, dy), 0, Math.PI * 2)
      break
    case 'ellipse':
      line.ellipse(x, y, Math.abs(dx), Math.abs(dy), 0, 0, Math.PI * 2)
      break
    case 'rect':
      line.rect(x, y, dx, dy)
      break
    case 'line':
    case 'arrow':
      line.moveTo(x, y)
      line.lineTo(u, v)
      if (tool === 'arrow') {
        const angle = Math.atan2(dy, dx)
        const size = Math.min(Math.max(38, thickness * 3), Math.hypot(dx, dy) * 0.45)
        head = new Path2D()
        for (const a of [angle - 0.48, angle + 0.48]) {
          head.moveTo(u, v)
          head.lineTo(u - size * Math.cos(a), v - size * Math.sin(a))
        }
      }
  }
  return { line, head }
}

function label(ctx: CanvasRenderingContext2D, stroke: Stroke) {
  ctx.font = 'bold ' + fontSize + 'px "Noto Sans KR Variable", sans-serif'
  ctx.textBaseline = 'top'
  const text = stroke.text ?? ''
  const length = Math.min(ctx.measureText(text).width, width - 12)
  const [x, y] = stroke.points[0]
  return {
    x: clamp(x, 6, width - length - 6),
    y: clamp(y, 6, ctx.canvas.height - fontSize - 6),
    text,
    length,
  }
}

export function paint(canvas: HTMLCanvasElement, drawing: Stroke[]) {
  const ctx = canvas.getContext('2d')!
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  ctx.lineCap = ctx.lineJoin = 'round'
  for (const stroke of drawing) {
    ctx.lineWidth = stroke.width ?? defaultStrokeWidth
    ctx.strokeStyle = stroke.color
    if (stroke.tool === 'text') {
      const { x, y, text, length } = label(ctx, stroke)
      ctx.strokeStyle = '#080d16'
      ctx.fillStyle = stroke.color
      ctx.strokeText(text, x, y, length)
      ctx.fillText(text, x, y, length)
    } else {
      const { line, head } = paths(stroke)
      if (stroke.dashed) ctx.setLineDash([20, 10 + ctx.lineWidth])
      ctx.stroke(line)
      ctx.setLineDash([])
      if (head) ctx.stroke(head)
    }
  }
}

export function hitStroke(canvas: HTMLCanvasElement, drawing: Stroke[], [x, y]: Point, radius: number) {
  const ctx = canvas.getContext('2d')!
  return drawing.findLastIndex((stroke) => {
    if (stroke.tool === 'text') {
      const { x: left, y: top, length } = label(ctx, stroke)
      return x >= left && x <= left + length && y >= top && y <= top + fontSize
    }
    ctx.lineWidth = radius * 2 + (stroke.width ?? defaultStrokeWidth)
    const { line, head } = paths(stroke)
    return ctx.isPointInStroke(line, x, y) || (head && ctx.isPointInStroke(head, x, y))
  })
}
