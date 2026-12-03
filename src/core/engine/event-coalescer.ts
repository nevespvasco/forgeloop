import type { RunEvent } from '@shared/domain'

type DeltaEvent = Extract<RunEvent, { type: 'step.delta' }>

export interface EventCoalescer {
  /** Queue a streamed delta, or flush the queue and forward any other event immediately. */
  publish(event: RunEvent): void
  /** Send everything queued right now. */
  flush(): void
}

/**
 * Merges the high-frequency `step.delta` events of a model stream before they cross the IPC bridge.
 *
 * Deltas are ephemeral (never persisted, they reuse the previous `seq`), so concatenating consecutive deltas for
 * the same run and step path loses nothing. Every other event flushes the queue first, so the renderer still sees
 * events in the order the engine produced them. This sits after `RunManager.record`, not around it.
 */
export function createEventCoalescer(send: (event: RunEvent) => void, intervalMs = 33): EventCoalescer {
  const pending = new Map<string, DeltaEvent>()
  let timer: ReturnType<typeof setTimeout> | undefined

  const flush = (): void => {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    if (pending.size === 0) return
    const batch = [...pending.values()]
    pending.clear()
    for (const event of batch) send(event)
  }

  return {
    flush,
    publish(event) {
      if (event.type !== 'step.delta') {
        flush()
        send(event)
        return
      }
      const key = `${event.runId}\u0000${event.path}`
      const queued = pending.get(key)
      pending.set(key, queued ? { ...event, text: queued.text + event.text } : event)
      if (timer === undefined) {
        timer = setTimeout(flush, intervalMs)
        timer.unref?.()
      }
    }
  }
}
