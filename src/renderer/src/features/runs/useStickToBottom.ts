import { useCallback, useEffect, useRef, type RefObject, type UIEvent } from 'react'

/** How close to the end (in px) still counts as "reading the end": past it, the view stops following the stream. */
const PIN_SLACK_PX = 40

/**
 * Follow a stream that grows at the bottom of a scroller, unless the reader scrolled up. Give `ref` and `onScroll` to
 * the scroller; `content` is whatever changes as the stream grows and `live` says whether it is still streaming.
 */
export function useStickToBottom<T extends HTMLElement>(content: unknown, live: boolean): { ref: RefObject<T | null>; onScroll(event: UIEvent<T>): void } {
  const ref = useRef<T>(null)
  const pinned = useRef(true)
  useEffect(() => {
    const el = ref.current
    if (live && el && pinned.current) el.scrollTop = el.scrollHeight
  }, [content, live])
  const onScroll = useCallback((event: UIEvent<T>) => {
    const el = event.currentTarget
    pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < PIN_SLACK_PX
  }, [])
  return { ref, onScroll }
}
