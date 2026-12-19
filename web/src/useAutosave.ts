import { useLayoutEffect, useRef, useState } from 'react'

export function useAutosave<T>(
  value: T,
  write: (value: T) => Promise<unknown>,
  onError?: (message: string) => void,
) {
  const previous = useRef(value)
  const pending = useRef(Promise.resolve(true))
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')

  function save(next = value) {
    setStatus('저장 중')
    setError('')
    const request = pending.current.then(async () => {
      try {
        await write(next)
        if (pending.current === request) setStatus('저장됨')
        return true
      } catch (err) {
        if (pending.current === request) {
          setStatus('저장 실패')
          const message = (err as Error).message
          setError(message)
          onError?.(message)
        }
        return false
      }
    })
    pending.current = request
  }

  useLayoutEffect(() => {
    if (previous.current === value) return
    previous.current = value
    save()
  }, [value])

  return { save, status, error, flush: () => pending.current }
}
