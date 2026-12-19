import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Focus } from 'lucide-react'
import { Icon } from './controls'

interface FollowProps {
  follow: boolean
  setFollow: (v: boolean) => void
}

export function FollowButton({ follow, setFollow }: FollowProps) {
  return (
    <Icon
      icon={Focus}
      label={follow ? '재생 위치 자동 추적 끄기' : '현재 재생 위치 따라가기'}
      active={follow}
      action={() => setFollow(!follow)}
    />
  )
}

interface RowsProps extends FollowProps {
  count: number
  current: number
  render: (i: number) => ReactNode
  empty: ReactNode
  filterKey: string
}

export function Rows({ count, current, follow, setFollow, render, empty, filterKey }: RowsProps) {
  const outer = useRef<HTMLDivElement>(null)
  const [top, setTop] = useState(0)
  const [height, setHeight] = useState(500)
  const row = 48
  const total = count * row
  const max = Math.max(0, total - height)
  useEffect(() => {
    const node = outer.current!
    const observer = new ResizeObserver(() => setHeight(node.clientHeight))
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    const node = outer.current!
    if (follow) node.scrollTop = Math.max(0, current - Math.floor((height / row) * 0.36)) * row
    setTop(node.scrollTop)
  }, [current, follow, filterKey, height, count])
  function manual() {
    if (max > 0 && follow) setFollow(false)
  }
  const start = Math.max(0, Math.min(count - 1, Math.floor(top / row) - 5))
  const end = Math.min(count, start + Math.ceil(height / row) + 11)
  return (
    <div className="row-view">
      <div
        ref={outer}
        className="rows"
        tabIndex={max > 0 ? 0 : undefined}
        onScroll={(e) => setTop(e.currentTarget.scrollTop)}
        onWheel={manual}
        onTouchMove={manual}
        onKeyDown={(e) => {
          if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(e.key)) manual()
        }}
      >
        {count ? (
          <div style={{ height: total, position: 'relative' }}>
            <div style={{ position: 'absolute', left: 0, right: 0, top: start * row }}>
              {Array.from({ length: end - start }, (_, i) => render(i + start))}
            </div>
          </div>
        ) : (
          empty
        )}
      </div>
      {max > 0 && (
        <input
          className="log-scroll"
          type="range"
          aria-label="기록 스크롤"
          aria-orientation="vertical"
          min={0}
          max={max}
          value={Math.min(top, max)}
          style={{ '--handle': Math.max(28, (height * height) / total) + 'px' } as CSSProperties}
          onPointerDown={manual}
          onChange={(e) => {
            manual()
            outer.current!.scrollTop = e.target.valueAsNumber
            setTop(outer.current!.scrollTop)
          }}
        />
      )}
    </div>
  )
}
