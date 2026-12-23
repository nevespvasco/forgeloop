import { useRef, type RefObject } from 'react'

/** The newest props, for an "Undo" pressed later: it must see the list as it is then, not as it was when the toast appeared. */
export function useUndoableList<T>(value: T): RefObject<T> {
  const latest = useRef(value)
  latest.current = value
  return latest
}
