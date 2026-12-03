import type { RunSummary } from '@shared/domain'
import type { LiveRun } from './runReducer'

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
  { id: 'failed', title: 'Failed', empty: 'No failed runs.' },
  { id: 'done', title: 'Done', empty: 'Finished runs appear here.' }
]

export function columnOf(status: RunSummary['status']): BoardColumnId {
  switch (status) {
    case 'awaiting-approval':
      return 'needs-you'
    case 'running':
      return 'running'
    case 'failed':
      return 'failed'
    case 'succeeded':
    case 'cancelled':
      return 'done'
  }
}

/** Prefer what the event stream knows over the (possibly older) list response. */
export function overlayLive(rows: readonly RunSummary[], live: Readonly<Record<string, LiveRun>>): RunSummary[] {
  const known = new Set(rows.map((r) => r.id))
  const merged = rows.map((row) => {
    const current = live[row.id]?.run
    return current ? { ...row, status: current.status, finishedAt: current.finishedAt, usage: current.usage } : row
  })
  // A run that just started may not be in the list yet.
  for (const { run } of Object.values(live)) {
    if (known.has(run.id)) continue
    merged.push({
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
      ...(run.trigger ? { trigger: run.trigger } : {}),
      ...(run.origin ? { origin: run.origin } : {})
    })
  }
  return merged
}

export function boardColumns(rows: readonly RunSummary[], limit = BOARD_LIMIT): BoardColumn[] {
  const sorted = [...rows].sort((a, b) => b.startedAt - a.startedAt)
  return COLUMNS.map((column) => {
    const all = sorted.filter((r) => columnOf(r.status) === column.id)
    const limited = column.id === 'failed' || column.id === 'done'
    return { ...column, runs: limited ? all.slice(0, limit) : all, total: all.length }
  })
}
