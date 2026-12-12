import type { Run, StepRun } from '@shared/domain'
import type { EvaluationView, WorkBoard } from '@autopilot/shared/api'
import type { TaskPhase, TaskRow } from '@autopilot/shared/types'
import type { TaskCardData, TaskColumnData, TaskPriority, TaskStatus } from '@nevespvasco/dark-ui-kit'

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

/** The tasks of one project grouped by phase, in the Work screen's order: what the task page's switcher lists. */
export function switcherGroups(tasks: readonly TaskRow[], projectId: string): { phase: TaskPhase; label: string; tasks: TaskRow[] }[] {
  const groups = new Map<TaskPhase, TaskRow[]>()
  for (const task of sortTasks(tasks.filter((t) => t.projectId === projectId))) groups.set(task.phase, [...(groups.get(task.phase) ?? []), task])
  return [...groups].map(([phase, list]) => ({ phase, label: PHASE_LABEL[phase], tasks: list }))
}

/** The task `step` places after (or before, with -1) the current one in the switcher's order, wrapping round; itself when it is alone. */
export function neighbourTask(tasks: readonly TaskRow[], current: Pick<TaskRow, 'projectId' | 'taskId'>, step: 1 | -1): TaskRow | undefined {
  const list = switcherGroups(tasks, current.projectId).flatMap((g) => g.tasks)
  const at = list.findIndex((t) => t.taskId === current.taskId)
  if (list.length === 0) return undefined
  if (at < 0) return list[0]
  return list[(at + step + list.length) % list.length]
}

// ---- the Work screen as the kit's Kanban board ----

/** The four columns of the kit's board, in words of this app: what waits, what runs, what needs a person, what is finished. */
export const KANBAN_COLUMNS: TaskColumnData[] = [
  { status: 'todo', title: 'Queued' },
  { status: 'in-progress', title: 'Working' },
  { status: 'in-review', title: 'Needs you' },
  { status: 'done', title: 'Done' }
]

const COLUMN_OF: Record<TaskPhase, TaskStatus> = {
  queued: 'todo',
  working: 'in-progress',
  'waiting-checks': 'in-progress',
  'waiting-review': 'in-review',
  blocked: 'in-review',
  paused: 'in-review',
  merged: 'done',
  promoted: 'done'
}

/** The kit's priority bars say how much a task needs a person: red when blocked, yellow when it waits for you, blue otherwise. */
const URGENCY: Record<TaskPhase, TaskPriority> = { blocked: 'high', 'waiting-review': 'medium', paused: 'medium', queued: 'low', working: 'low', 'waiting-checks': 'low', merged: 'low', promoted: 'low' }
const DOT: Record<TaskPhase, string> = {
  queued: 'var(--text-faint)',
  working: 'var(--info)',
  'waiting-checks': 'var(--info)',
  'waiting-review': 'var(--warning)',
  blocked: 'var(--error)',
  paused: 'var(--text-muted)',
  merged: 'var(--success)',
  promoted: 'var(--success)'
}
/** Finished tasks kept on a board; the older ones stay in the history and the Usage screen. */
export const DONE_SHOWN = 6

/** The words the kit's board shows that are not ours by default. */
export const KANBAN_LABELS = {
  taskBoard: 'Tasks',
  noLabels: '',
  estimate: (size: string): string => `size ${size}`,
  created: (when: string): string => when,
  priority: (level: TaskPriority): string => (level === 'high' ? 'Blocked' : level === 'medium' ? 'Waits for you' : 'On its own'),
  status: { todo: 'Queued', 'in-progress': 'Working', 'in-review': 'Needs you', done: 'Done' } as Record<TaskStatus, string>
}

export function agoLabel(at: number, now: number = Date.now()): string {
  const minutes = Math.max(0, Math.round((now - at) / 60_000))
  if (minutes < 1) return 'updated just now'
  if (minutes < 60) return `updated ${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 48) return `updated ${hours} h ago`
  return `updated ${Math.round(hours / 24)} d ago`
}

/** One project's tasks as cards of the kit's board, and how many finished ones were left out. */
export function kanbanOf(tasks: readonly TaskRow[], now: number = Date.now()): { cards: TaskCardData[]; hidden: number } {
  const open = sortTasks(tasks.filter((t) => COLUMN_OF[t.phase] !== 'done'))
  const finished = [...tasks.filter((t) => COLUMN_OF[t.phase] === 'done')].sort((a, b) => b.updatedAt - a.updatedAt)
  const shown = finished.slice(0, DONE_SHOWN)
  const card = (t: TaskRow): TaskCardData => ({
    id: t.taskId,
    key: t.taskId,
    title: t.title,
    status: COLUMN_OF[t.phase],
    priority: URGENCY[t.phase],
    ...(t.size ? { estimate: t.size } : {}),
    created: agoLabel(t.updatedAt, now),
    labels: [{ name: PHASE_LABEL[t.phase], color: DOT[t.phase] }],
    ...(t.pullRequest ? { pullRequest: `#${t.pullRequest.number}` } : {}),
    ...(t.fixAttempts ? { progress: `${t.fixAttempts} ${t.fixAttempts === 1 ? 'fix' : 'fixes'}` } : {})
  })
  return { cards: [...open, ...shown].map(card), hidden: finished.length - shown.length }
}

/** The tasks waiting for a person (blocked, stopped or waiting for an approval), most urgent first. */
export function needsYou(tasks: readonly TaskRow[]): TaskRow[] {
  return sortTasks(tasks.filter((t) => t.phase === 'blocked' || t.phase === 'waiting-review' || t.phase === 'paused'))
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

// ---- the orchestration of one task: its whole life as the kit's orchestration canvas draws it ----

export type OrchestrationStatus = 'done' | 'running' | 'failed' | 'needs' | 'queued'

/** What a card is about, so the page can give it an icon. */
export type OrchestrationKind = 'task' | 'plan' | 'read' | 'implement' | 'verify' | 'check' | 'review' | 'fix' | 'ui' | 'pull-request' | 'ci' | 'approval' | 'merge' | 'tracker'

export interface OrchestrationNode {
  id: string
  tag: string
  name: string
  kind: OrchestrationKind
  status: OrchestrationStatus
  task: string
  model: string
  cost?: string
  /** Seconds a running card has been running, for its ticking time. */
  liveSeconds?: number
  time?: string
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

/** A step of the factory, as much of it as the drawing needs (the run's own snapshot of its factory). */
export interface PlannedStep {
  id: string
  title: string
  kind: string
  steps?: readonly PlannedStep[]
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

/** The kit's card size and design width (`AgentOrchestration`): every position below is in its native pixels. */
export const ORCH_CARD = { w: 178, h: 81 } as const
export const ORCH_WIDTH = 1160
const COLUMN_GAP = 54
const ROOT_Y = 70
const COLUMN_Y = ROOT_Y + ORCH_CARD.h + 64
const HELPER_STEP = ORCH_CARD.h + 26
const HELPER_INDENT = 34
/** Cards under one column; the rest are summed up in the last one so the canvas never runs off. */
export const MAX_HELPERS = 5

/** The steps every task has, before its run exists: the template's spine. */
const DEFAULT_SPINE: PlannedStep[] = [
  { id: 'classify', title: 'Choose the checks', kind: 'plan' },
  { id: 'implement', title: 'Implement the task', kind: 'generate' },
  { id: 'verify', title: 'Verify until everything passes', kind: 'loop', steps: [{ id: 'baseline', title: 'Project checks', kind: 'command' }] },
  { id: 'pr', title: 'Open the pull request', kind: 'pull-request' }
]

const PHASE_ORDER: Record<TaskPhase, number> = { queued: 0, paused: 0, working: 1, 'waiting-checks': 2, 'waiting-review': 3, blocked: -1, merged: 4, promoted: 5 }

function rootStatus(phase: TaskPhase): OrchestrationStatus {
  if (phase === 'blocked') return 'failed'
  if (phase === 'waiting-review') return 'needs'
  if (phase === 'merged' || phase === 'promoted') return 'done'
  if (phase === 'working' || phase === 'waiting-checks') return 'running'
  return 'queued'
}

function childKind(kind: string, id: string): OrchestrationKind {
  if (kind === 'command') return 'check'
  if (kind === 'review') return 'review'
  if (kind === 'refine') return 'fix'
  if (kind === 'device' || id === 'ui-run') return 'ui'
  if (kind === 'plan') return 'read'
  return 'check'
}

function line(text: string | undefined, max = 90): string {
  return (text ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
}

function secondsLabel(s: number): string {
  return s >= 60 ? `${Math.floor(s / 60)}m ${Math.floor(s % 60)}s` : `${Math.max(0, Math.round(s))}s`
}

export interface OrchestrationInput {
  run?: Pick<Run, 'id' | 'stepRuns' | 'startedAt'> & { factory?: { steps?: readonly PlannedStep[] } }
  task: Pick<TaskRow, 'taskId' | 'title' | 'phase' | 'fixAttempts' | 'pullRequest' | 'agentState' | 'reason' | 'reviewersRequested'>
  integrationBranch?: string
  source?: string
}

/**
 * The whole life of a task as the kit's orchestration canvas wants it: the task on top, five stages hanging off its bus side by
 * side (plan, implement, verify, pull request, merge), and under each stage what it is made of. Every step of the run's factory is
 * drawn from the start, queued until it runs; the stages after the run (checks, approval, merge, writing back) come from the task.
 */
export function orchestrationOf(input: OrchestrationInput, now: number = Date.now()): { rootId: string; nodes: OrchestrationNode[]; rows: OrchestrationTraceRow[]; runSeconds: number } {
  const { run, task } = input
  const spine = run?.factory?.steps?.length ? run.factory.steps : DEFAULT_SPINE
  const byPath = new Map<string, StepRun>()
  for (const step of run?.stepRuns ?? []) byPath.set(step.path, step)
  const startedAt = run?.startedAt ?? now
  const runSeconds = run ? Math.max(0, (now - run.startedAt) / 1000) : 0
  const live = (s: StepRun | undefined): Partial<OrchestrationNode> => {
    if (!s?.startedAt) return {}
    if (s.status === 'running') return { liveSeconds: Math.max(0, (now - s.startedAt) / 1000) }
    return s.finishedAt ? { time: secondsLabel((s.finishedAt - s.startedAt) / 1000) } : {}
  }
  const cost = (s: StepRun | undefined): Partial<OrchestrationNode> => (s?.usage?.costUsd !== undefined ? { cost: `$${s.usage.costUsd.toFixed(2)}` } : {})
  // A task whose run is no longer readable but already has a pull request went through its steps.
  const pastRun = !run && !!task.pullRequest
  const ofStep = (_planned: PlannedStep, s: StepRun | undefined): Pick<OrchestrationNode, 'status' | 'task' | 'model'> & Partial<OrchestrationNode> => (!s && pastRun ? { status: 'done', task: '', model: '' } : {
    status: s ? STEP_STATUS[s.status] : 'queued',
    task: line(s?.error ?? s?.output) || (s ? '' : 'Not started yet'),
    model: s?.model ?? '',
    ...live(s),
    ...cost(s)
  })
  // The latest round of a loop: its children are `<loop>#<round>/<child>`.
  const latestRound = (loopId: string): number => {
    let round = 0
    for (const path of byPath.keys()) {
      const m = new RegExp(`^${loopId.replace(/[^a-z0-9_-]/gi, '')}#(\\d+)/`).exec(path)
      if (m) round = Math.max(round, Number(m[1]))
    }
    return round
  }

  const stage = (id: string, tag: string, name: string, kind: OrchestrationKind, body: Omit<OrchestrationNode, 'id' | 'tag' | 'name' | 'kind' | 'x' | 'y' | 'parent'>, helpers: Omit<OrchestrationNode, 'x' | 'y' | 'parent'>[]) => ({ id, tag, name, kind, body, helpers })
  const stages: ReturnType<typeof stage>[] = []
  const phaseAt = PHASE_ORDER[task.phase]

  // 1. Plan: choosing the checks, and the readers when a large task reads in parallel first.
  const plan = spine.find((s) => s.kind === 'plan' && !s.steps)
  const readers = spine.find((s) => s.kind === 'parallel')
  if (plan) {
    const helpers = (readers?.steps ?? []).map((r) => {
      const s = byPath.get(`${readers?.id}/${r.id}`)
      return { id: `${readers?.id}/${r.id}`, tag: 'READ', name: r.title, kind: 'read' as const, ...ofStep(r, s) }
    })
    stages.push(stage(plan.id, 'PLAN', plan.title, 'plan', ofStep(plan, byPath.get(plan.id)), helpers))
  }
  // 2. Implement.
  const implement = spine.find((s) => s.kind === 'generate')
  if (implement) stages.push(stage(implement.id, 'IMPLEMENT', implement.title, 'implement', ofStep(implement, byPath.get(implement.id)), []))
  // 3. Verify: the loop, and under it the checks of its latest round.
  const verify = spine.find((s) => s.kind === 'loop')
  if (verify) {
    const round = latestRound(verify.id)
    const children = (verify.steps ?? []).map((c) => {
      const path = `${verify.id}#${Math.max(1, round)}/${c.id}`
      const s = byPath.get(path)
      return { id: path, tag: c.kind === 'review' ? 'REVIEW' : c.kind === 'refine' ? 'FIX' : 'CHECK', name: c.title, kind: childKind(c.kind, c.id), ...ofStep(c, s) }
    })
    const loopRun = byPath.get(verify.id)
    const own = ofStep(verify, loopRun)
    const anyRunning = children.some((c) => c.status === 'running')
    const anyFailed = children.some((c) => c.status === 'failed')
    const status: OrchestrationStatus = loopRun ? own.status : anyRunning ? 'running' : anyFailed ? 'failed' : children.length > 0 && children.every((c) => c.status === 'done') ? 'done' : round > 0 ? 'running' : 'queued'
    stages.push(stage(verify.id, 'VERIFY', round > 0 ? `${verify.title} · round ${round}` : verify.title, 'verify', { ...own, status, task: own.task === 'Not started yet' && round > 0 ? `${children.filter((c) => c.status === 'done').length} of ${children.length} passed` : own.task }, children))
  }
  // 4. Pull request: opening it, following its checks, and the fixes for failing ones.
  const pr = spine.find((s) => s.kind === 'pull-request')
  const prRun = pr ? byPath.get(pr.id) : undefined
  const opened = !!task.pullRequest
  const fixes = task.fixAttempts ?? 0
  const checksStatus: OrchestrationStatus = !opened ? 'queued' : task.phase === 'waiting-checks' ? 'running' : task.phase === 'blocked' && phaseAt < 3 ? 'failed' : phaseAt >= 3 || task.phase === 'blocked' ? 'done' : 'running'
  stages.push(
    stage(pr?.id ?? 'pr', 'PULL REQUEST', pr?.title ?? 'Open the pull request', 'pull-request', {
      ...(pr ? ofStep(pr, prRun) : { status: 'queued' as const, task: '', model: '' }),
      ...(opened ? { status: 'done' as const, task: `#${task.pullRequest?.number} into ${input.integrationBranch ?? 'the integration branch'}` } : {}),
      model: 'GitHub'
    }, [
      { id: 'ci', tag: 'CI', name: 'Follow the checks', kind: 'ci', status: checksStatus, task: !opened ? 'After the pull request opens' : task.phase === 'blocked' && checksStatus === 'failed' ? line(task.reason) : checksStatus === 'done' ? 'Green' : 'Waiting for the checks', model: 'GitHub' },
      ...(fixes > 0 ? [{ id: 'fixes', tag: 'FIX', name: `Fix the failing checks · ${fixes} ${fixes === 1 ? 'attempt' : 'attempts'}`, kind: 'fix' as const, status: (task.phase === 'waiting-checks' ? 'running' : checksStatus === 'failed' ? 'failed' : 'done') as OrchestrationStatus, task: 'A fix run in the same worktree, then a push', model: '' }] : [])
    ])
  )
  // 5. Merge: the human approval, the merge into the integration branch, and writing back to the source.
  const merged = task.phase === 'merged' || task.phase === 'promoted'
  stages.push(
    stage('merge', 'MERGE', `Merge into ${input.integrationBranch ?? 'the integration branch'}`, 'merge', {
      status: merged ? 'done' : task.phase === 'waiting-review' ? 'needs' : 'queued',
      task: merged ? 'Merged' : 'Only with a human approval on the latest commit',
      model: 'GitHub'
    }, [
      { id: 'approval', tag: 'APPROVAL', name: 'A person approves', kind: 'approval', status: merged ? 'done' : task.phase === 'waiting-review' ? 'needs' : 'queued', task: task.phase === 'waiting-review' ? line(task.reason) || 'Waiting for an approval' : task.reviewersRequested ? 'Reviewers asked' : 'Reviewers are asked when the checks pass', model: '' },
      { id: 'writeback', tag: 'TRACKER', name: 'Write back to the task', kind: 'tracker', status: merged ? 'done' : 'queued', task: task.agentState ? `State: ${task.agentState}` : 'State, follow-ups, worktree removed', model: input.source ?? '' }
    ])
  )

  // Positions: the stages side by side under the task, centred on the design width; helpers stacked under their stage.
  const count = stages.length
  const span = count * ORCH_CARD.w + (count - 1) * COLUMN_GAP
  const left = Math.max(0, Math.round((ORCH_WIDTH - span - HELPER_INDENT) / 2))
  const root: OrchestrationNode = {
    id: 'task',
    tag: 'TASK',
    name: `${task.taskId} ${task.title}`.slice(0, 60),
    kind: 'task',
    status: rootStatus(task.phase),
    task: line(task.reason) || (task.agentState ? `In "${task.agentState}"` : 'Taken from the tracker'),
    model: input.source ?? '',
    x: left + Math.floor((count - 1) / 2) * (ORCH_CARD.w + COLUMN_GAP),
    y: ROOT_Y,
    ...(run && rootStatus(task.phase) === 'running' ? { liveSeconds: runSeconds } : {})
  }
  const nodes: OrchestrationNode[] = [root]
  stages.forEach((st, i) => {
    const x = left + i * (ORCH_CARD.w + COLUMN_GAP)
    nodes.push({ id: st.id, tag: st.tag, name: st.name.slice(0, 60), kind: st.kind, ...st.body, x, y: COLUMN_Y, parent: 'task' })
    const shown = st.helpers.length > MAX_HELPERS ? st.helpers.slice(0, MAX_HELPERS - 1) : st.helpers
    shown.forEach((h, k) => nodes.push({ ...h, name: h.name.slice(0, 60), x: x + HELPER_INDENT, y: COLUMN_Y + (k + 1) * HELPER_STEP, parent: st.id }))
    if (shown.length < st.helpers.length) {
      const rest = st.helpers.slice(shown.length)
      const worst: OrchestrationStatus = rest.some((h) => h.status === 'failed') ? 'failed' : rest.some((h) => h.status === 'running') ? 'running' : rest.some((h) => h.status === 'needs') ? 'needs' : rest.every((h) => h.status === 'done') ? 'done' : 'queued'
      nodes.push({ id: `${st.id}/more`, tag: st.tag, name: `${rest.length} more`, kind: rest[0]?.kind ?? 'check', status: worst, task: rest.map((h) => h.name).join(', ').slice(0, 90), model: '', x: x + HELPER_INDENT, y: COLUMN_Y + MAX_HELPERS * HELPER_STEP, parent: st.id })
    }
  })

  const rows: OrchestrationTraceRow[] = (run?.stepRuns ?? []).map((s) => {
    const nested = s.path.includes('/')
    const start = s.startedAt ? Math.max(0, (s.startedAt - startedAt) / 1000) : 0
    const end = s.finishedAt ?? now
    return { id: s.path, name: `${s.title}${s.iteration ? ` · round ${s.iteration}` : ''}`.slice(0, 60), depth: nested ? 1 : 0, start, duration: s.startedAt ? Math.max(0.1, (end - s.startedAt) / 1000) : 0.1, ...(s.status === 'running' ? { running: true } : {}) }
  })
  return { rootId: 'task', nodes, rows, runSeconds }
}
