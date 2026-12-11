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
