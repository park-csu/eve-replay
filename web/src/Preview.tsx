import { useEffect, useRef, useState } from 'react'
import { media, releaseMedia, stamp, type Fight } from './model'
import { dps, type Sample } from './analysis'
import type { WarpAttempt } from './combatLog'
import { CapacitorRate, TackleSummary } from './Warfare'

/** Only open the secondary decoder on a deliberate hover, while paused. */
export function Preview({
  fight,
  time,
  sample,
  tackle,
  capacitor,
  seconds,
  left,
  video,
}: {
  fight: Fight
  time: number
  sample: Sample
  tackle?: WarpAttempt[]
  capacitor?: Sample
  seconds: number
  left: string
  video: boolean
}) {
  const ref = useRef<HTMLVideoElement>(null)
  const [visible, show] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => show(true), 180)
    return () => clearTimeout(timer)
  }, [])
  useEffect(() => {
    const node = ref.current
    if (node) return () => releaseMedia(node)
  }, [visible, video])
  useEffect(() => {
    if (!visible || !video) return
    const node = ref.current
    if (!node) return
    const timer = setTimeout(() => {
      node.currentTime = time / 1000
    }, 80)
    return () => clearTimeout(timer)
  }, [time, visible, video])
  if (!visible) return null
  const { dealt, taken } = sample
  return (
    <div className="peek" style={{ left: 'min(max(104px,' + left + '), 100% - 104px)' }}>
      {video && (
        <video
          muted
          playsInline
          ref={ref}
          src={media(fight, 'video.mp4')}
          preload="metadata"
          aria-hidden
        />
      )}
      <div>
        <time>{stamp(time, true)}</time>
        <span className="muted">최근 {seconds}초</span>
      </div>
      {tackle && <TackleSummary events={tackle} />}
      <div>
        <b className="dealt">↗ {dps(dealt)} DPS</b>
        <b className="taken">↙ {dps(taken)} DPS</b>
      </div>
      {capacitor && (
        <div>
          <span>Capacitor Warfare</span>
          <CapacitorRate sample={capacitor} unit />
        </div>
      )}
    </div>
  )
}
