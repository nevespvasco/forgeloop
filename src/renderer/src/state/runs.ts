import { useEffect } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { RunEvent, RunSummary } from '@shared/domain'
import { api } from '@/api'
import { errorMessage } from '@/lib/errors'
import {
  gatesFromEvents,
  inferGate,
  isStaleEvent,
  pruneLive,
  reduceRunEvent,
  type LiveRun
} from '@/lib/runReducer'
import { reuseSummary } from '@/lib/board'
import { navigate } from '@/lib/router'
import { hotSingleton, hotStore } from './hot'
import { toast } from './toasts'

interface RunsState {
  live: Record<string, LiveRun>
  /** Bumped whenever a run finishes, so lists can refetch. */
  finishedTick: number
  /** Bumped whenever a run starts. */
  startedTick: number
  put(live: LiveRun): void
  apply(event: RunEvent): void
}

/*
 * HMR (dev only): this module owns the run store AND the ingestion state (coalescing queue, last seq per
 * run, hydration buffers, the push-event subscription). If Vite re-evaluates it after an edit, all of that
 * must stay the same objects, otherwise the old subscription keeps feeding an orphaned store and the UI
 * stops updating. So: the store comes from `hotStore`, the ingestion state from `hotSingleton`, and the
 * single subscription forwards to `sync.handler`, which each evaluation of this module points at its own
 * (newest) `ingestRunEvent`.
 */
/** When each run was last put or updated, so eviction drops the one nobody has looked at for longest. */
const touchedAt = new Map<string, number>()
let touchClock = 0
const touch = (id: string): void => void touchedAt.set(id, ++touchClock)

export const useRuns = hotStore<RunsState>(import.meta.hot, 'runs', (set) => ({
  live: {},
  finishedTick: 0,
  startedTick: 0,
  put: (live) =>
    set((s) => {
      touch(live.run.id)
      return { live: pruneLive({ ...s.live, [live.run.id]: live }, touchedAt) }
    }),
  apply: (event) =>
    set((s) => {
      const previous = s.live[event.runId]
      const next = reduceRunEvent(previous, event)
      if (next === previous) return s
      if (next) touch(event.runId)
      const patch: Partial<RunsState> = { live: pruneLive({ ...s.live, ...(next ? { [event.runId]: next } : {}) }, touchedAt) }
      if (event.type === 'run.finished') patch.finishedTick = s.finishedTick + 1
      if (event.type === 'run.started') patch.startedTick = s.startedTick + 1
      return patch
    })
}))

/* -------------------------------------------------------------------------- */
/* Ingestion: coalesce streaming deltas into one store update per frame        */
/* -------------------------------------------------------------------------- */

type DeltaEvent = Extract<RunEvent, { type: 'step.delta' }>

const ingestion = hotSingleton(import.meta.hot, 'runs.ingestion', () => ({
  pendingDeltas: new Map<string, DeltaEvent>(),
  lastSeq: new Map<string, number>(),
  /** Runs being fetched because an event arrived for a run we have not seen. */
  hydrating: new Map<string, RunEvent[]>(),
  frame: 0
}))
const { pendingDeltas, lastSeq, hydrating } = ingestion

function flushDeltas(): void {
  if (ingestion.frame) {
    cancelAnimationFrame(ingestion.frame)
    ingestion.frame = 0
  }
  if (pendingDeltas.size === 0) return
  const batch = [...pendingDeltas.values()]
  pendingDeltas.clear()
  for (const delta of batch) useRuns.getState().apply(delta)
}

function queueDelta(event: DeltaEvent): void {
  const key = `${event.runId}\u0000${event.path}`
  const queued = pendingDeltas.get(key)
  pendingDeltas.set(key, queued ? { ...event, text: queued.text + event.text } : event)
  if (!ingestion.frame) ingestion.frame = requestAnimationFrame(flushDeltas)
}

function announce(event: RunEvent): void {
  const live = useRuns.getState().live[event.runId]
  const where = live?.run.factoryName ?? 'a run'
  if (event.type === 'approval.requested') {
    // The question is on this page already; a toast would only cover its buttons.
    if (window.location.hash.includes(event.runId) || window.location.hash.startsWith('#/needs-you')) return
    const what = event.gate === 'command' ? `${event.step.title} in ${where} is asking to run a command.` : event.gate === 'condition' ? `The AI is not sure about a condition in ${event.step.title} (${where}).` : `${event.step.title} in ${where} is waiting for you.`
    toast.warning('Needs you', what, {
      label: 'Review',
      run: () => openRun(live?.run.factoryId, event.runId)
    })
  } else if (event.type === 'run.finished') {
    if (event.status === 'succeeded') toast.success('Run finished', where)
    else if (event.status === 'failed') toast.error(`Run failed: ${where}`, event.error, { label: 'Open run', run: () => openRun(live?.run.factoryId, event.runId) })
  }
}

export function openRun(factoryId: string | undefined, runId: string): void {
  navigate(factoryId ? { page: 'factory', id: factoryId, tab: 'task', runId } : { page: 'history', runId })
}

async function hydrate(runId: string, buffered: RunEvent[] = []): Promise<void> {
  hydrating.set(runId, buffered)
  try {
    const run = await api.runs.get(runId)
    if (!run) return
    let gates = {}
    if (run.status === 'awaiting-approval') {
      try {
        gates = gatesFromEvents(await api.runs.events(runId))
      } catch {
        gates = Object.fromEntries(
          run.stepRuns.filter((s) => s.status === 'awaiting-approval').map((s) => [s.path, inferGate(s)])
        )
      }
    }
    if (!useRuns.getState().live[runId]) useRuns.getState().put({ run, gates })
    // Deltas that raced the snapshot may already be inside it; everything else is idempotent.
    for (const event of buffered) if (event.type !== 'step.delta') useRuns.getState().apply(event)
  } finally {
    hydrating.delete(runId)
  }
}

export function ingestRunEvent(event: RunEvent): void {
  const seen = lastSeq.get(event.runId) ?? 0
  if (isStaleEvent(event, seen)) return
  if (event.type !== 'step.delta') lastSeq.set(event.runId, event.seq)

  const buffer = hydrating.get(event.runId)
  if (buffer) {
    buffer.push(event)
    return
  }
  if (event.type === 'step.delta') {
    queueDelta(event)
    return
  }
  flushDeltas()
  if (event.type !== 'run.started' && !useRuns.getState().live[event.runId]) {
    void hydrate(event.runId, [event]).catch(() => undefined)
    return
  }
  useRuns.getState().apply(event)
  announce(event)
}

/** The one place that is subscribed to the API; `handler` is replaced on every hot reload of this module. */
const sync = hotSingleton(import.meta.hot, 'runs.sync', () => ({ handler: undefined as ((event: RunEvent) => void) | undefined }))
sync.handler = ingestRunEvent

/** Subscribes once to push events and restores runs that were already in flight. Returns unsubscribe. */
export function startRunSync(): () => void {
  const unsubscribe = api.onRunEvent((event) => sync.handler?.(event))
  api.runs
    .active()
    .then((active) =>
      Promise.all(active.filter((r) => !useRuns.getState().live[r.id] && !hydrating.has(r.id)).map((r) => hydrate(r.id)))
    )
    .catch((error) => toast.error('Could not restore running work', errorMessage(error)))
  return () => {
    unsubscribe()
    flushDeltas()
  }
}

/* -------------------------------------------------------------------------- */
/* Hooks                                                                      */
/* -------------------------------------------------------------------------- */

export type RunLoad = { status: 'loading' } | { status: 'missing' } | { status: 'error'; message: string }

const loadStatus = hotStore<{ byId: Record<string, RunLoad | undefined>; set(id: string, value: RunLoad | undefined): void }>(
  import.meta.hot,
  'runs.loadStatus',
  (set) => ({
    byId: {},
    set: (id, value) => set((s) => ({ byId: { ...s.byId, [id]: value } }))
  })
)

async function ensureRun(runId: string): Promise<void> {
  if (useRuns.getState().live[runId] || hydrating.has(runId)) return
  loadStatus.getState().set(runId, { status: 'loading' })
  try {
    await hydrate(runId)
    loadStatus.getState().set(runId, useRuns.getState().live[runId] ? undefined : { status: 'missing' })
  } catch (error) {
    loadStatus.getState().set(runId, { status: 'error', message: errorMessage(error) })
  }
}

/** Live view of a run: from the event-driven store, hydrating from the API on first use. */
export function useLiveRun(runId: string | undefined): { live?: LiveRun; load?: RunLoad; retry(): void } {
  const live = useRuns((s) => (runId ? s.live[runId] : undefined))
  const load = loadStatus((s) => (runId ? s.byId[runId] : undefined))
  useEffect(() => {
    if (runId && !live) void ensureRun(runId)
  }, [runId, live])
  return {
    live,
    load: live ? undefined : (load ?? (runId ? { status: 'loading' } : undefined)),
    retry: () => runId && void ensureRun(runId)
  }
}

const summaryCache = new Map<string, RunSummary>()

/**
 * Live runs as list rows, without step output. The rows are reused while nothing a list shows has changed, so a
 * component that selects this does not re-render for every streamed token (unlike selecting `s.live`).
 */
export function useLiveSummaries(): Record<string, RunSummary> {
  return useRuns(
    useShallow((s) => {
      const out: Record<string, RunSummary> = {}
      for (const [id, { run }] of Object.entries(s.live)) {
        const summary = reuseSummary(summaryCache.get(id), run)
        summaryCache.set(id, summary)
        out[id] = summary
      }
      // Runs evicted from the store leave the cache too.
      if (summaryCache.size > Object.keys(out).length) for (const id of summaryCache.keys()) if (!(id in out)) summaryCache.delete(id)
      return out
    })
  )
}

export function useAwaitingCount(): number {
  return useRuns((s) => Object.values(s.live).filter((l) => l.run.status === 'awaiting-approval').length)
}
