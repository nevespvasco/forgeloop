import type { Run, RunSummary } from '@shared/domain'
import { followUpsOf } from '@shared/follow-ups'
import { openFollowUpCount } from './followUps'

export type BoardColumnId = 'needs-you' | 'running' | 'failed' | 'done'

export interface BoardColumn {
  id: BoardColumnId
  title: string
  /** Shown when the column is empty. */
  empty: string
  runs: RunSummary[]
  /** Runs that belong here, including those hidden by the per-column limit. */
  total: number
}

/** Finished columns show only the latest runs. */
export const BOARD_LIMIT = 15

const COLUMNS: readonly Pick<BoardColumn, 'id' | 'title' | 'empty'>[] = [
  { id: 'needs-you', title: 'Needs you', empty: 'Nothing is waiting for approval.' },
  { id: 'running', title: 'Running', empty: 'No run is in progress.' },
  { id: 'failed', title: 'Failed or stopped', empty: 'No failed or stopped runs.' },
  { id: 'done', title: 'Done', empty: 'Finished runs appear here.' }
]

export function columnOf(status: RunSummary['status']): BoardColumnId {
  switch (status) {
    case 'awaiting-approval':
      return 'needs-you'
    case 'running':
      return 'running'
    case 'failed':
    case 'cancelled':
      return 'failed'
    case 'succeeded':
      return 'done'
  }
}

/** The list-row shape of a live run: what every page that merely lists runs needs, without any step output. */
export function summaryOfLive(run: Run): RunSummary {
  return {
    id: run.id,
    factoryId: run.factoryId,
    factoryName: run.factoryName,
    status: run.status,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    usage: run.usage,
    input: run.input.slice(0, 280),
    stepCount: run.stepRuns.length,
    models: [],
    ...(openFollowUpCount(followUpsOf(run)) > 0 ? { openFollowUps: openFollowUpCount(followUpsOf(run)) } : {}),
    ...(run.trigger ? { trigger: run.trigger } : {}),
    ...(run.origin ? { origin: run.origin } : {})
  }
}

/**
 * Returns `previous` when the run still describes the same row. Streamed output changes `stepRuns` on every frame
 * but never these fields, so lists that select summaries keep the same objects and do not re-render per token.
 */
export function reuseSummary(previous: RunSummary | undefined, run: Run): RunSummary {
  if (
    previous &&
    previous.status === run.status &&
    previous.finishedAt === run.finishedAt &&
    previous.startedAt === run.startedAt &&
    previous.usage === run.usage &&
    previous.stepCount === run.stepRuns.length &&
    previous.factoryName === run.factoryName &&
    previous.trigger === run.trigger &&
    previous.origin === run.origin &&
    (previous.openFollowUps ?? 0) === openFollowUpCount(followUpsOf(run))
  )
    return previous
  return summaryOfLive(run)
}

/** Prefer what the event stream knows over the (possibly older) list response. */
export function overlayLive(rows: readonly RunSummary[], live: Readonly<Record<string, RunSummary>>): RunSummary[] {
  const known = new Set(rows.map((r) => r.id))
  const merged = rows.map((row) => {
    const current = live[row.id]
    return current ? { ...row, status: current.status, finishedAt: current.finishedAt, usage: current.usage } : row
  })
  // A run that just started may not be in the list yet. One that ended and is not in it was archived or deleted.
  for (const run of Object.values(live)) if (!known.has(run.id) && (run.status === 'running' || run.status === 'awaiting-approval')) merged.push(run)
  return merged
}

/**
 * The live runs that belong to one project. A summary does not carry its project, so it is found through the
 * run's factory (every factory belongs to exactly one project). With no project chosen, every live run is kept.
 */
export function liveInProject(
  live: Readonly<Record<string, RunSummary>>,
  projectId: string,
  projectOfFactory: ReadonlyMap<string, string | undefined>
): Record<string, RunSummary> {
  if (!projectId) return { ...live }
  return Object.fromEntries(Object.entries(live).filter(([, run]) => projectOfFactory.get(run.factoryId) === projectId))
}

export function boardColumns(rows: readonly RunSummary[], limit = BOARD_LIMIT): BoardColumn[] {
  const sorted = [...rows].sort((a, b) => b.startedAt - a.startedAt)
  return COLUMNS.map((column) => {
    const all = sorted.filter((r) => columnOf(r.status) === column.id)
    const limited = column.id === 'failed' || column.id === 'done'
    return { ...column, runs: limited ? all.slice(0, limit) : all, total: all.length }
  })
}
