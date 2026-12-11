import type { RunSummary } from '@shared/domain'
import { workItemLabel } from '../../../shared/work'

export type KitInboxStatus = 'waiting' | 'running' | 'done' | 'failed'

export interface KitInboxItem {
  id: string
  title: string
  description: string
  status: KitInboxStatus
  elapsedSeconds?: number
  waitingSeconds?: number
  toolCalls?: number
  model?: string
  approval?: { approveLabel: string; rejectLabel: string }
}

export const INBOX_COLUMNS = [
  { id: 'needs-you', label: 'Needs you', statuses: ['waiting'] as KitInboxStatus[] },
  { id: 'running', label: 'Running', statuses: ['running'] as KitInboxStatus[] },
  { id: 'failed', label: 'Failed or stopped', statuses: ['failed'] as KitInboxStatus[] },
  { id: 'done', label: 'Done', statuses: ['done'] as KitInboxStatus[] }
]

export function statusOfRun(status: RunSummary['status']): KitInboxStatus {
  return status === 'awaiting-approval' ? 'waiting' : status === 'running' ? 'running' : status === 'succeeded' ? 'done' : 'failed'
}

const clip = (text: string, max: number): string => {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

/**
 * A run as the kit's agent inbox takes it: the factory (with its project when every project is on one board) is the title, what
 * the run was asked is the description, and a run that waits for approval carries the two buttons. `now` makes the times of
 * the runs that are going; a finished run's time is how long it took.
 */
export function toInboxItem(run: RunSummary, project: string | undefined, now: number): KitInboxItem {
  const status = statusOfRun(run.status)
  const description = run.origin ? `${workItemLabel(run.origin.ref)} · ${run.origin.title}` : clip(run.input, 160) || 'Empty task'
  const seconds = Math.max(0, Math.round(((run.finishedAt ?? now) - run.startedAt) / 1000))
  return {
    id: run.id,
    title: project ? `${run.factoryName} · ${project}` : run.factoryName,
    description,
    status,
    ...(status === 'waiting' ? { waitingSeconds: seconds } : { elapsedSeconds: seconds }),
    ...(run.models[0] ? { model: run.models[0] } : {}),
    ...(status === 'waiting' ? { approval: { approveLabel: 'Open run', rejectLabel: 'Not now' } } : {})
  }
}

export const BOARD_STATUS_TEXT: Record<KitInboxStatus, string> = {
  waiting: 'Waiting for you',
  running: 'Running',
  done: 'Done',
  failed: 'Failed or stopped'
}

/** The board's filter tabs: every run, then each column with its count. */
export function boardTabs(counts: Record<string, number>): { id: string; label: string; count: number }[] {
  const all = INBOX_COLUMNS.reduce((n, c) => n + (counts[c.id] ?? 0), 0)
  return [{ id: 'all', label: 'All', count: all }, ...INBOX_COLUMNS.map((c) => ({ id: c.id, label: c.label, count: counts[c.id] ?? 0 }))]
}

/** Which column a run is in. */
export function columnOfRun(run: RunSummary): string {
  const status = statusOfRun(run.status)
  return INBOX_COLUMNS.find((c) => c.statuses.includes(status))?.id ?? 'done'
}

/**
 * A run as the kit's board takes it. It carries no `approval`: whatever a run waits for (a command to edit, a pull request
 * plan, a question, a typed reason) is answered in the run itself, so the detail panel only offers *Open run*. The models and
 * steps stand where the board has its "sources" and "tool calls" counts.
 */
export function toBoardTask(run: RunSummary, project: string | undefined, now: number) {
  const { approval: _approval, ...item } = toInboxItem(run, project, now)
  const status = item.status
  return {
    ...item,
    status,
    agent: run.models.join(', ') || 'No model yet',
    statusText: BOARD_STATUS_TEXT[status],
    searches: run.models.length,
    toolCalls: run.stepCount
  }
}
