import { useSyncExternalStore } from 'react'

/**
 * One shared clock for every live timer on screen. Each timer reads `useNow()`; the interval runs only while at least
 * one component is subscribed, so an idle app and a long streamed answer pay for a single tick per second.
 */
const listeners = new Set<() => void>()
let timer: ReturnType<typeof setInterval> | null = null
let snapshot = Date.now()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (timer === null) {
    snapshot = Date.now()
    timer = setInterval(() => {
      snapshot = Date.now()
      for (const l of listeners) l()
    }, 1000)
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && timer !== null) {
      clearInterval(timer)
      timer = null
    }
  }
}

export function useNow(): number {
  return useSyncExternalStore(subscribe, () => snapshot, () => snapshot)
}

/** `83_000` -> `1m 23s`; under a minute `7s`; the sub-second case reads `<1s` so a fresh timer is never blank. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  if (total < 1) return '<1s'
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  if (h > 0) return `${h}h ${m}m`
  if (m > 0) return `${m}m ${s}s`
  return `${s}s`
}
