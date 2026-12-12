import type { Run, StepRun } from '@shared/domain'
import type { EvaluationView, WorkBoard } from '@autopilot/shared/api'
import type { TaskPhase, TaskRow } from '@autopilot/shared/types'

/** Pure view logic of the Work screen: kept out of the components so it is tested without a DOM (ADR-0093). */

export type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'error' | 'info'

export const PHASE_LABEL: Record<TaskPhase, string> = {
  queued: 'Queued',
  working: 'Working',
  'waiting-checks': 'Waiting for checks',
  'waiting-review': 'Waiting for review',
  merged: 'Merged',
  promoted: 'In production',
  blocked: 'Blocked',
  paused: 'Paused'
}

export const PHASE_TONE: Record<TaskPhase, Tone> = {
  queued: 'neutral',
  working: 'accent',
  'waiting-checks': 'info',
  'waiting-review': 'warning',
  merged: 'success',
  promoted: 'success',
  blocked: 'error',
  paused: 'neutral'
}

/** What a person may press for a task in this phase. */
export function taskActions(row: Pick<TaskRow, 'phase'>): { stop: boolean; resume: boolean } {
  return {
    stop: row.phase === 'working' || row.phase === 'waiting-checks' || row.phase === 'waiting-review',
    resume: row.phase === 'paused' || row.phase === 'blocked'
  }
}

/** Tasks in the order a person scans them: needs attention first, then what runs, then what waits, then what is done. */
const ORDER: Record<TaskPhase, number> = { blocked: 0, 'waiting-review': 1, working: 2, 'waiting-checks': 3, paused: 4, queued: 5, merged: 6, promoted: 7 }
export function sortTasks(tasks: readonly TaskRow[]): TaskRow[] {
  return [...tasks].sort((a, b) => ORDER[a.phase] - ORDER[b.phase] || b.updatedAt - a.updatedAt)
}

export function tasksByProject(board: Pick<WorkBoard, 'projects' | 'tasks'>): { id: string; name: string; tasks: TaskRow[] }[] {
  return board.projects.map((p) => ({ id: p.id, name: p.name, tasks: sortTasks(board.tasks.filter((t) => t.projectId === p.id)) }))
}

export function formatDuration(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000))
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`
}

export function describeEvaluation(e: EvaluationView | undefined, now: number = Date.now()): string {
  if (!e) return 'Not looked at yet.'
  const window = e.remaining === null ? 'No allowance window is reported' : `${Math.round(e.remaining * 100)}% of the window is left`
  const fit = e.of === 0 ? 'nothing ready' : `${e.fits} of ${e.of} ready tasks fit`
  const reset = e.remaining !== null && e.resetAt && e.resetAt > now ? `, it resets in ${formatDuration(e.resetAt - now)}` : ''
  return `${fit} · ${window}${reset}`
}

export function sizeLabel(size: TaskRow['size']): string {
  return size ?? '–'
}

// ---- the orchestration of one task: the steps of its run as cards and trace rows ----

export type OrchestrationStatus = 'done' | 'running' | 'failed' | 'needs' | 'queued'

export interface OrchestrationNode {
  id: string
  tag: string
  name: string
  status: OrchestrationStatus
  task: string
  model: string
  cost?: string
  x: number
  y: number
  parent?: string
}

export interface OrchestrationTraceRow {
  id: string
  name: string
  depth: number
  start: number
  duration: number
  running?: boolean
}

const STEP_STATUS: Record<StepRun['status'], OrchestrationStatus> = {
  pending: 'queued',
  running: 'running',
  'awaiting-approval': 'needs',
  succeeded: 'done',
  failed: 'failed',
  skipped: 'done',
  cancelled: 'failed'
}

const TAG: Partial<Record<StepRun['kind'], string>> = { plan: 'PLAN', generate: 'IMPLEMENT', refine: 'FIX', review: 'REVIEW', command: 'CHECK', loop: 'VERIFY', 'pull-request': 'PULL REQUEST' }

const CARD_W = 260
const CARD_H = 150

/**
 * The steps of a run as the kit's orchestration canvas wants them: each top-level step below the one before it, the steps of
 * a verify round beside the round's step. The root is the task itself and takes the worst status of its steps.
 */
export function orchestrationOf(
  run: Pick<Run, 'id' | 'stepRuns' | 'startedAt'>,
  taskTitle: string,
  now: number = Date.now()
): { rootId: string; nodes: OrchestrationNode[]; rows: OrchestrationTraceRow[]; runSeconds: number } {
  const root: OrchestrationNode = { id: 'task', tag: 'TASK', name: taskTitle.slice(0, 60), status: 'queued', task: 'Taken from the tracker', model: '', x: 0, y: 0 }
  const nodes: OrchestrationNode[] = [root]
  const rows: OrchestrationTraceRow[] = []
  let column = 0
  let line = 0
  let lastTop = 'task'
  for (const step of run.stepRuns) {
    const nested = step.path.includes('/')
    if (nested) column += 1
    else {
      column = 0
      line += 1
    }
    const node: OrchestrationNode = {
      id: step.path,
      tag: TAG[step.kind] ?? step.kind.toUpperCase(),
      name: `${step.title}${step.iteration ? ` · round ${step.iteration}` : ''}`.slice(0, 60),
      status: STEP_STATUS[step.status],
      task: (step.error ?? step.output ?? '').replace(/\s+/g, ' ').slice(0, 90),
      model: step.model ?? '',
      ...(step.usage?.costUsd !== undefined ? { cost: `$${step.usage.costUsd.toFixed(2)}` } : {}),
      x: column * (CARD_W + 24),
      y: line * (CARD_H + 30),
      parent: lastTop
    }
    if (!nested) lastTop = step.path
    nodes.push(node)
    const start = step.startedAt ? Math.max(0, (step.startedAt - run.startedAt) / 1000) : 0
    const end = step.finishedAt ?? now
    rows.push({ id: step.path, name: node.name, depth: nested ? 1 : 0, start, duration: step.startedAt ? Math.max(0.1, (end - step.startedAt) / 1000) : 0.1, ...(step.status === 'running' ? { running: true } : {}) })
  }
  const steps = nodes.slice(1)
  root.status = steps.some((n) => n.status === 'failed') ? 'failed' : steps.some((n) => n.status === 'running') ? 'running' : steps.length > 0 && steps.every((n) => n.status === 'done') ? 'done' : 'queued'
  return { rootId: 'task', nodes, rows, runSeconds: Math.max(0, (now - run.startedAt) / 1000) }
}
