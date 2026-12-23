import { useEffect, useRef } from 'react'
import { toast } from '@/state/toasts'

/**
 * Fields here save when they lose focus or once typing settles. A page left with the keyboard, or right after the last key, does neither:
 * this runs the pending save as the field goes away. `flush` must do nothing when there is nothing to save.
 */
export function useFlushOnLeave(flush: () => void): void {
  const latest = useRef(flush)
  latest.current = flush
  useEffect(() => () => latest.current(), [])
}

/** For text that must not be saved by itself (a key, a list entry): says so when the page is left with it still typed. The text is not kept. */
export function useWarnUnsaved(text: string, what: string): void {
  useFlushOnLeave(() => {
    if (text.trim()) toast.warning(`${what} was not saved`, 'It was still in its box when you left. Go back and enter it again to keep it.')
  })
}
