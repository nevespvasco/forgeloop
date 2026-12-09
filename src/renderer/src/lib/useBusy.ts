import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * Which async action of a view is running, so its button shows the wait and no action starts twice. `run(key, work)`
 * ignores a call while any action is in flight (a ref, so two clicks before a re-render are still one), and clears the
 * key when the work settles, whether it succeeded or threw. The work reports its own errors.
 */
export function useBusy<K extends string = string>(): { busy: K | undefined; run(key: K, work: () => Promise<unknown>): Promise<void> } {
  const [busy, setBusy] = useState<K>()
  const inFlight = useRef(false)
  // A view that unmounts mid-action (deleting the thing it shows) must not set state afterwards.
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const run = useCallback(async (key: K, work: () => Promise<unknown>): Promise<void> => {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(key)
    try {
      await work()
    } finally {
      inFlight.current = false
      if (mounted.current) setBusy(undefined)
    }
  }, [])
  return { busy, run }
}
