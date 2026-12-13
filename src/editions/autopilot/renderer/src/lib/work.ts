import type { Run, StepRun } from '@shared/domain'
import { describeResumePoint, resumePoint } from '@shared/resume-helpers'
import type { EvaluationView, WorkBoard } from '@autopilot/shared/api'
import type { TaskPhase, TaskRow } from '@autopilot/shared/types'
import type { AgentInboxColumn, AgentInboxItem, AgentInboxLogEntry, AgentInboxStatus, CriticalPathAgent, CriticalPathEdge, CriticalPathSpan } from '@nevespvasco/dark-ui-kit'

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

/**
 * What the Resume button says (ADR-0113): where the task goes on, or that it starts again. It mirrors what the lifecycle does: a task with a
 * pull request has its checks looked at again; one without goes on with the run that stopped, if that run and its worktree are still there,
 * and starts from the queue otherwise.
 */
export function resumeLabel(row: Pick<TaskRow, 'pullRequest' | 'worktreeRemoved'>, run: Pick<Run, 'status' | 'factory' | 'stepRuns'> | null | undefined): string {
  if (row.pullRequest) return 'Check again'
  if (!run || row.worktreeRemoved || (run.status !== 'failed' && run.status !== 'cancelled')) return 'Start again'
  return describeResumePoint(resumePoint(run.factory.steps, run.stepRuns))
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

// ---- the Work screen as the kit's Agent Inbox ----

/** Finished tasks kept on a board; the older ones stay in the history and the Usage screen. */
export const DONE_SHOWN = 6

const INBOX_STATUS: Record<Exclude<TaskPhase, 'queued'>, AgentInboxStatus> = {
  // The inbox only offers a decision (Resume) to a run that waits, and a blocked task does wait for a person.
  blocked: 'waiting',
  'waiting-review': 'waiting',
  paused: 'waiting',
  working: 'running',
  'waiting-checks': 'running',
  merged: 'done',
  promoted: 'done'
}

/** Columns of the inbox, in this app's words: what needs a person, what runs, what is finished. */
export const INBOX_COLUMNS: AgentInboxColumn[] = [
  { id: 'needs-you', label: 'Needs you', statuses: ['failed', 'waiting'] },
  { id: 'working', label: 'Working', statuses: ['running'] },
  { id: 'done', label: 'Done', statuses: ['done'] }
]

export function agoLabel(at: number, now: number = Date.now()): string {
  const minutes = Math.max(0, Math.round((now - at) / 60_000))
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  if (hours < 48) return `${hours}h ago`
  return `${Math.round(hours / 24)}d ago`
}

/** What happened to a task, oldest first, from the facts the row holds (a log line is never model text). */
function logOf(t: TaskRow, now: number): AgentInboxLogEntry[] {
  const lines: { at: number; text: string }[] = []
  if (t.pullRequest) lines.push({ at: t.updatedAt, text: `Pull request #${t.pullRequest.number} is open` })
  if (t.fixAttempts) lines.push({ at: t.updatedAt, text: `${t.fixAttempts} ${t.fixAttempts === 1 ? 'attempt' : 'attempts'} to fix the checks` })
  if (t.blockedAt) lines.push({ at: t.blockedAt, text: 'Blocked' })
  if (t.mergedAt) lines.push({ at: t.mergedAt, text: 'Merged' })
  return lines.sort((x, y) => x.at - y.at).map((l, i) => ({ id: `${t.taskId}-${i}`, text: l.text, time: agoLabel(l.at, now) }))
}

/** One task as a card of the kit's inbox. A task that can be resumed carries the decision: Resume, or open it. */
export function inboxItem(t: TaskRow, now: number = Date.now()): AgentInboxItem | undefined {
  if (t.phase === 'queued') return undefined
  const status = INBOX_STATUS[t.phase]
  const can = taskActions(t)
  return {
    id: t.taskId,
    title: `${t.taskId} ${t.title}`,
    description: t.reason ?? (t.pullRequest ? `${PHASE_LABEL[t.phase]}, pull request #${t.pullRequest.number}.` : `${PHASE_LABEL[t.phase]}.`),
    status,
    ...(status === 'waiting' || status === 'failed' ? { waitingSeconds: Math.max(0, Math.round((now - (t.blockedAt ?? t.updatedAt)) / 1000)) } : {}),
    log: logOf(t, now),
    ...(can.resume ? { approval: { approveLabel: 'Resume', rejectLabel: 'Open task' } } : {})
  }
}

/** One project's tasks for the inbox: open ones first, the latest finished ones, how many older ones were left out, and what is queued. */
export function inboxOf(tasks: readonly TaskRow[], now: number = Date.now()): { items: AgentInboxItem[]; hidden: number; queued: TaskRow[] } {
  const open = sortTasks(tasks.filter((t) => t.phase !== 'queued' && INBOX_STATUS[t.phase] !== 'done'))
  const finished = tasks.filter((t) => t.phase !== 'queued' && INBOX_STATUS[t.phase] === 'done').sort((a, b) => b.updatedAt - a.updatedAt)
  const items = [...open, ...finished.slice(0, DONE_SHOWN)].map((t) => inboxItem(t, now)).filter((i): i is AgentInboxItem => i !== undefined)
  return { items, hidden: Math.max(0, finished.length - DONE_SHOWN), queued: tasks.filter((t) => t.phase === 'queued') }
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

export type LaneTaskStatus = 'done' | 'running' | 'failed' | 'waiting'

export interface OrchestrationLane {
  id: string
  name: string
  model: string
  status?: 'running' | 'needs-you'
  tasks: { id: string; label: string; start: number; end?: number; status: LaneTaskStatus }[]
}

const LANE_STATUS: Record<StepRun['status'], LaneTaskStatus> = {
  pending: 'waiting',
  running: 'running',
  'awaiting-approval': 'waiting',
  succeeded: 'done',
  failed: 'failed',
  skipped: 'done',
  cancelled: 'failed'
}

/**
 * The same run as lanes on a clock: one lane per top-level step of the run, named as the run's factory names it (a loop or a
 * parallel group keeps its children in its own lane), one bar per step run, in minutes before the edge. The edge is now while something runs, else when the last step
 * ended, so a finished run is not squeezed against the left. `windowMinutes` covers the whole run.
 */
export function lanesOf(run: (Pick<Run, 'stepRuns' | 'startedAt'> & { factory?: { steps?: readonly PlannedStep[] } }) | undefined, now: number = Date.now()): { lanes: OrchestrationLane[]; windowMinutes: number; tickMinutes: number } {
  const planned = new Map((run?.factory?.steps ?? []).map((p) => [p.id, p.title]))
  const steps = (run?.stepRuns ?? []).filter((s) => s.startedAt !== undefined)
  const open = steps.some((s) => s.status === 'running' || s.status === 'awaiting-approval' || !s.finishedAt)
  const edge = open || steps.length === 0 ? now : Math.max(...steps.map((s) => s.finishedAt ?? now))
  const ago = (at: number): number => Math.max(0, (edge - at) / 60_000)
  const lanes = new Map<string, OrchestrationLane>()
  for (const s of steps) {
    const top = s.path.split(/[/#]/)[0] ?? s.path
    let lane = lanes.get(top)
    if (!lane) {
      const own = steps.find((o) => o.path === top)
      lane = { id: top, name: (planned.get(top) ?? own?.title ?? s.title).slice(0, 40), model: '', tasks: [] }
      lanes.set(top, lane)
    }
    if (s.model) lane.model = s.model
    const status = LANE_STATUS[s.status]
    if (s.status === 'awaiting-approval') lane.status = 'needs-you'
    else if (s.status === 'running' && lane.status !== 'needs-you') lane.status = 'running'
    // A loop's or group's own run spans its children: drawing it too would cover them.
    if (s.path === top && steps.some((o) => o.path !== top && o.path.split(/[/#]/)[0] === top)) continue
    lane.tasks.push({
      id: s.path,
      label: `${s.title}${s.iteration ? ` · round ${s.iteration}` : ''}`.slice(0, 60),
      start: ago(s.startedAt ?? edge),
      ...(status === 'done' || status === 'failed' ? { end: ago(s.finishedAt ?? edge) } : {}),
      status
    })
  }
  const earliest = run ? Math.min(run.startedAt, ...steps.map((s) => s.startedAt ?? edge)) : edge
  const span = Math.max(1, ago(earliest))
  const windowMinutes = Math.max(5, Math.ceil(span * 1.05))
  const tickMinutes = [1, 2, 5, 10, 15, 30, 60, 120, 240, 360, 720].find((t) => windowMinutes / t <= 6) ?? 1440
  return { lanes: [...lanes.values()], windowMinutes, tickMinutes }
}

// ---- Critical path ------------------------------------------------------------------------------------------------------------

export interface CriticalPathFailure {
  /** The span that ended the run, when a step did; absent when the run failed with no failed step. */
  spanId?: string
  title: string
  error: string
  /** True when it is the fix run that failed, not the task's own run. */
  inFix: boolean
}

export interface CriticalPathView {
  agents: CriticalPathAgent[]
  spans: CriticalPathSpan[]
  edges: CriticalPathEdge[]
  /** Every span whose step failed, even one a later round recovered from. */
  failed: string[]
  failure?: CriticalPathFailure
  /** True when the wait between the task's run and the fix run was shortened, so the axis does not stretch over hours of waiting for checks. */
  collapsed: boolean
  /** Seconds the time axis ticks at, so a run of hours does not draw hundreds of ticks. */
  tickEvery: number
}

const ROW_COLORS = ['#8b87d8', '#4ea2f0', '#5cc59a', '#e0a458', '#d27fb0', '#7fc4c9']
const ROW_PATTERNS = ['000111111', '111101111', '101010101', '010111010', '110110000', '011011011']
const FIX_GAP_S = 30
const TICKS = [10, 30, 60, 120, 300, 600, 1800, 3600, 7200, 21600, 43200]

const inside = (path: string, parent: string): boolean => path.startsWith(`${parent}/`) || path.startsWith(`${parent}#`)

/**
 * The run of a task as the kit's critical-path chart: one row per stage (and one for the fix run), one block per step that ran.
 * A block depends on the block that ended last before it started, so steps run side by side share a predecessor and the
 * chart's own critical path runs through the slowest chain. The step that ended the run is named in `failure`.
 */
export function criticalPathOf(input: { run?: Run | undefined; fixRun?: Run | undefined; fixAttempt?: number | undefined }, now: number = Date.now()): CriticalPathView {
  const { run, fixRun } = input
  const agents: CriticalPathAgent[] = []
  const spans: CriticalPathSpan[] = []
  const edges: CriticalPathEdge[] = []
  const failed: string[] = []
  const empty: CriticalPathView = { agents, spans, edges, failed, collapsed: false, tickEvery: 30 }
  if (!run) return empty
  const origin = Math.min(run.startedAt, ...run.stepRuns.flatMap((s) => (s.startedAt === undefined ? [] : [s.startedAt])))
  const planned = new Map(((run.factory?.steps ?? []) as readonly PlannedStep[]).map((p) => [p.id, p.title]))
  const rowOf = new Map<string, string>()
  const lastFailed: { main?: CriticalPathSpan; fix?: CriticalPathSpan } = {}
  const errors = new Map<string, string>()

  let shift = 0
  const addRun = (source: Run, prefix: string, fixed: boolean): void => {
    const steps = source.stepRuns.filter((s) => s.startedAt !== undefined)
    if (fixed) {
      // Earlier fix attempts are not drawn, so the wait for checks before this one is shortened to FIX_GAP_S.
      const mainEnd = Math.max(0, ...spans.map((x) => x.end))
      const fixStart = Math.min(source.startedAt, ...steps.map((x) => x.startedAt ?? source.startedAt))
      shift = Math.max(0, (fixStart - origin) / 1000 - mainEnd - FIX_GAP_S)
    }
    for (const s of steps) {
      if (steps.some((o) => o.path !== s.path && inside(o.path, s.path))) continue // a container's own bar would cover its children
      const top = fixed ? 'fix' : (s.path.split(/[/#]/)[0] ?? s.path)
      if (!rowOf.has(top)) {
        const index = agents.length
        rowOf.set(top, top)
        const own = steps.find((o) => o.path === top)
        agents.push({
          id: top,
          name: fixed ? `Fix attempt${input.fixAttempt ? ` ${input.fixAttempt}` : ''}` : (planned.get(top) ?? own?.title ?? s.title).slice(0, 28),
          color: ROW_COLORS[index % ROW_COLORS.length] ?? '#8b87d8',
          pattern: ROW_PATTERNS[index % ROW_PATTERNS.length] ?? '000111111'
        })
      }
      const start = Math.max(0, ((s.startedAt ?? origin) - origin) / 1000 - (fixed ? shift : 0))
      const end = Math.max(start + 1, ((s.finishedAt ?? now) - origin) / 1000 - (fixed ? shift : 0))
      const kind: CriticalPathSpan['kind'] = s.status === 'awaiting-approval' ? 'wait' : s.kind === 'command' || s.kind === 'device' ? 'tool' : 'agent'
      const span: CriticalPathSpan = { id: `${prefix}${s.path}`, agentId: top, start, end, kind, label: `${s.title}${s.iteration ? ` · round ${s.iteration}` : ''}`.slice(0, 60) }
      spans.push(span)
      if (s.status === 'failed') {
        failed.push(span.id)
        errors.set(span.id, s.error ?? '')
        if (fixed) lastFailed.fix = span
        else lastFailed.main = span
      }
    }
  }
  addRun(run, '', false)
  if (fixRun) addRun(fixRun, 'fix:', true)

  for (const s of spans) {
    let before: CriticalPathSpan | undefined
    for (const o of spans) if (o.id !== s.id && o.start < s.start + 0.001 && o.end <= s.start + 0.5 && (!before || o.end > before.end)) before = o
    if (before) edges.push({ from: before.id, to: s.id })
  }

  let failure: CriticalPathFailure | undefined
  const ended = fixRun?.status === 'failed' ? { source: fixRun, span: lastFailed.fix, inFix: true } : run.status === 'failed' ? { source: run, span: lastFailed.main, inFix: false } : undefined
  if (ended) {
    const span = ended.span
    const text = (span ? errors.get(span.id) : '') || ended.source.error || 'No reason was recorded.'
    failure = { ...(span ? { spanId: span.id } : {}), title: span?.label ?? 'The run', error: text, inFix: ended.inFix }
    if (span) span.label = `Failed · ${span.label ?? ''}`.slice(0, 60)
  }
  const total = Math.max(1, ...spans.map((s) => s.end))
  const tickEvery = TICKS.find((t) => total / t <= 8) ?? 86400
  return { agents, spans, edges, failed, collapsed: shift > 0, ...(failure ? { failure } : {}), tickEvery }
}
