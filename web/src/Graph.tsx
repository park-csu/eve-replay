import { memo, useId } from 'react'
import { upperBound } from './model'
import type { Sample } from './analysis'

export interface Axis {
  start: number
  span: number
  width: number
}
export type Metric = 'dealt' | 'taken'
export const Graph = memo(function Graph({
  points,
  peak,
  axis,
  metric,
  mirrored = false,
}: {
  points: Sample[]
  peak: number
  axis: Axis
  metric: Metric
  mirrored?: boolean
}) {
  const { start, span, width } = axis
  const shade = useId()
  const x = (p: Sample) => Math.max(0, ((p.ms - start) * width) / span).toFixed(2)
  const floor = mirrored ? 36 : 34
  const y = (p: Sample) => (floor - (p[metric] / peak) * (floor - 3)).toFixed(2)
  const begin = Math.max(0, upperBound(points, start, (p) => p.ms) - 1)
  let value = points[begin][metric]
  let stroke = (mirrored ? 'M0 36V' : 'M0 ') + y(points[begin])
  for (let i = begin + 1; i < points.length && points[i].ms < start + span; i++) {
    const point = points[i]
    if (point[metric] === value) continue
    // The two halves of the capacitor chart share a neutral zero line.
    stroke += (mirrored && value === 0 ? 'M' + x(point) + ' 36' : 'H' + x(point)) + 'V' + y(point)
    value = point[metric]
  }
  if (!mirrored || value) stroke += 'H' + width
  const fill = stroke + (mirrored ? 'V36Z' : 'V35H0Z')
  return (
    <svg
      className="graph"
      width="100%"
      height="100%"
      viewBox={'0 0 ' + width + ' 36'}
      preserveAspectRatio="none"
      aria-hidden
    >
      <defs>
        <linearGradient id={shade} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="currentColor" offset="0%" stopOpacity=".46" />
          <stop stopColor="currentColor" offset="100%" stopOpacity=".055" />
        </linearGradient>
      </defs>
      <path d={'M0 18 H' + width} stroke="currentColor" strokeDasharray="2 5" strokeOpacity=".14" />
      <path d={fill} fill={'url(#' + shade + ')'} />
      <path
        d={stroke}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  )
})
