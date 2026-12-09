import { useEffect, useRef, useState } from 'react'

/** How long a leaving element stays mounted: a little longer than `--dur-exit`, so its exit animation finishes. */
export const EXIT_MS = 120

/** `mounted` stays true for `ms` after `open` turns false; `closing` is true during that time. */
export function usePresence(open: boolean, ms = EXIT_MS): { mounted: boolean; closing: boolean } {
  const [mounted, setMounted] = useState(open)
  useEffect(() => {
    if (open) {
      setMounted(true)
      return
    }
    const timer = window.setTimeout(() => setMounted(false), ms)
    return () => window.clearTimeout(timer)
  }, [open, ms])
  return { mounted: open || mounted, closing: !open && mounted }
}

export interface Presence<T> {
  item: T
  leaving: boolean
}

/**
 * Keeps items that just left the list for `ms` more, flagged `leaving`, in the position they had, so each can play an
 * exit animation. Items are matched by `key`.
 */
export function mergeLeaving<T>(previous: readonly Presence<T>[], next: readonly T[], key: (item: T) => string): Presence<T>[] {
  const nextKeys = new Set(next.map(key))
  const out: Presence<T>[] = next.map((item) => ({ item, leaving: false }))
  previous.forEach((entry, index) => {
    if (nextKeys.has(key(entry.item))) return
    // Re-insert after the item that used to precede it, so a leaving row does not jump.
    const before = previous[index - 1]
    const at = before ? out.findIndex((o) => key(o.item) === key(before.item)) + 1 : 0
    out.splice(Math.min(Math.max(at, 0), out.length), 0, { item: entry.item, leaving: true })
  })
  return out
}

export function useLeaving<T>(items: readonly T[], key: (item: T) => string, ms = EXIT_MS): Presence<T>[] {
  const [list, setList] = useState<Presence<T>[]>(() => items.map((item) => ({ item, leaving: false })))
  const keyRef = useRef(key)
  keyRef.current = key
  useEffect(() => {
    setList((prev) => mergeLeaving(prev, items, keyRef.current))
    const timer = window.setTimeout(() => setList((prev) => prev.filter((p) => !p.leaving)), ms)
    return () => window.clearTimeout(timer)
  }, [items, ms])
  // Until the effect runs, show the new items, so a push is never a frame late.
  const keys = new Set(list.map((p) => keyRef.current(p.item)))
  return items.every((i) => keys.has(keyRef.current(i))) ? list : mergeLeaving(list, items, keyRef.current)
}
