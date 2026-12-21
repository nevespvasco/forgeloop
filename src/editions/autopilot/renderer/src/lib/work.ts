import type { Run, StepRun } from '@shared/domain'
import { FAILURE_KIND_LABEL, type FailurePattern } from '@shared/failures-helpers'
import { describeResumePoint, resumePoint } from '@shared/resume-helpers'
import type { EvaluationView, WorkBoard } from '@autopilot/shared/api'
import type { TaskPhase, TaskRow } from '@autopilot/shared/types'
import type { AgentInboxColumn, AgentInboxItem, AgentInboxLogEntry, AgentInboxStatus } from 'aifactory-ui'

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
  paused: 'Paused',
  'waiting-prerequisite': 'Waiting for the base'
}

export const PHASE_TONE: Record<TaskPhase, Tone> = {
  queued: 'neutral',
  working: 'accent',
  'waiting-checks': 'info',
  'waiting-review': 'warning',
  merged: 'success',
  promoted: 'success',
  blocked: 'error',
  paused: 'neutral',
  'waiting-prerequisite': 'info'
}

/** What a person may press for a task in this phase. */
export function taskActions(row: Pick<TaskRow, 'phase'>): { stop: boolean; resume: boolean } {
  return {
    stop: row.phase === 'working' || row.phase === 'waiting-checks' || row.phase === 'waiting-review',
    resume: row.phase === 'paused' || row.phase === 'blocked' || row.phase === 'waiting-prerequisite'
  }
}

/**
 * Whether the task page should keep asking for the run. A task that is working or waiting for checks is live, but so is a run
 * that has not reached its end: Stop moves the task to paused at once while the engine is still winding the run down, and a page
 * that stopped asking then would keep showing the last "running" it read until the person left and came back.
 */
export function pageIsLive(row: Pick<TaskRow, 'phase'> | undefined, run: Pick<Run, 'status'> | null | undefined): boolean {
  if (row?.phase === 'working' || row?.phase === 'waiting-checks') return true
  return run?.status === 'running' || run?.status === 'awaiting-approval'
}

/**
 * What the Resume button says (ADR-0113): where the task goes on, or that it starts again. It mirrors what the lifecycle does: a task with a
 * pull request has its checks looked at again; one without goes on with the run that stopped, if that run and its worktree are still there,
 * and starts from the queue otherwise.
 */
export function resumeLabel(row: Pick<TaskRow, 'pullRequest' | 'worktreeRemoved'> & { phase?: TaskRow['phase'] }, run: Pick<Run, 'status' | 'factory' | 'stepRuns'> | null | undefined): string {
  if (row.phase === 'waiting-prerequisite') return 'Start again now'
  if (row.pullRequest) return 'Check again'
  if (!run || row.worktreeRemoved || (run.status !== 'failed' && run.status !== 'cancelled')) return 'Start again'
  return describeResumePoint(resumePoint(run.factory.steps, run.stepRuns))
}

/** Tasks in the order a person scans them: needs attention first, then what runs, then what waits, then what is done. */
const ORDER: Record<TaskPhase, number> = { blocked: 0, 'waiting-review': 1, working: 2, 'waiting-checks': 3, paused: 4, 'waiting-prerequisite': 4, queued: 5, merged: 6, promoted: 7 }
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
  'waiting-prerequisite': 'waiting',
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
  /** What the steps drawn by this card used, for the Tokens & cost tab and the card's panel. Cards with no model call have none. */
  usage?: OrchestrationUsage
}

/** Tokens and dollars of one card: its own step, plus the earlier rounds and hidden steps it stands for. */
export interface OrchestrationUsage {
  /** All input tokens, the cached ones included. */
  input: number
  output: number
  /** Of `input`, the tokens read from the provider's cache. */
  cached: number
  cost: number
  /** Seconds the card's own step took, once it ended. */
  seconds?: number
}

/** One line of the Events tab, built from the run's step records. */
export interface OrchestrationEvent {
  id: string
  /** Seconds from the start of the run. */
  at: number
  /** The card the event belongs to. */
  nodeId: string
  kind: 'retry' | 'error' | 'info'
  text: string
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
  { id: 'base-checks', title: 'Measure the checks on the base', kind: 'command' },
  { id: 'classify', title: 'Choose the checks', kind: 'plan' },
  { id: 'implement', title: 'Implement the task', kind: 'generate' },
  { id: 'verify', title: 'Verify until everything passes', kind: 'loop', steps: [{ id: 'baseline', title: 'Project checks', kind: 'command' }] },
  { id: 'pr', title: 'Open the pull request', kind: 'pull-request' }
]

const PHASE_ORDER: Record<TaskPhase, number> = { queued: 0, paused: 0, 'waiting-prerequisite': 0, working: 1, 'waiting-checks': 2, 'waiting-review': 3, blocked: -1, merged: 4, promoted: 5 }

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
  run?: Pick<Run, 'id' | 'stepRuns' | 'startedAt'> & Partial<Pick<Run, 'status' | 'finishedAt'>> & { factory?: { steps?: readonly PlannedStep[] } }
  task: Pick<TaskRow, 'taskId' | 'title' | 'phase' | 'fixAttempts' | 'pullRequest' | 'agentState' | 'reason' | 'reviewersRequested'>
  integrationBranch?: string
  source?: string
}

/**
 * The whole life of a task as the kit's orchestration canvas wants it: the task on top, five stages hanging off its bus side by
 * side (plan, implement, verify, pull request, merge), and under each stage what it is made of. Every step of the run's factory is
 * drawn from the start, queued until it runs; the stages after the run (checks, approval, merge, writing back) come from the task.
 */
export function orchestrationOf(
  input: OrchestrationInput,
  now: number = Date.now()
): { rootId: string; nodes: OrchestrationNode[]; rows: OrchestrationTraceRow[]; events: OrchestrationEvent[]; runSeconds: number; totals: { tokens: number; cost: number } } {
  const { run, task } = input
  const spine = run?.factory?.steps?.length ? run.factory.steps : DEFAULT_SPINE
  const byPath = new Map<string, StepRun>()
  for (const step of run?.stepRuns ?? []) byPath.set(step.path, step)
  const startedAt = run?.startedAt ?? now
  const end = run ? runEnd(run, now) : now
  const runSeconds = run ? Math.max(0, (end - run.startedAt) / 1000) : 0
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
    model: s?.model ? (s.effort ? `${s.model} · ${s.effort}` : s.model) : '',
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
  // A large task is built slice by slice (ADR-0117): the loop that builds them is the implementing, not the verifying.
  const implement = spine.find((s) => s.kind === 'generate') ?? spine.find((s) => s.kind === 'loop' && s.id === 'build')
  if (implement) {
    const loopRun = byPath.get(implement.id)
    const ledger = loopRun?.ledger
    // A slice loop with a ledger (ADR-0133): one card per slice under the stage. Titles are model text, shown as plain text.
    const current = ledger ? ledger.items.findIndex((_, i) => !ledger.done.includes(i)) : -1
    const helpers = (ledger?.items ?? []).map((item, i) => ({
      id: `${implement.id}/slice-${i + 1}`,
      tag: 'SLICE',
      name: `${i + 1}. ${item.title}`,
      kind: 'implement' as const,
      status: (ledger?.failedChecks.includes(i) ? 'failed' : ledger?.done.includes(i) ? 'done' : i === current && loopRun?.status === 'running' ? 'running' : 'queued') as OrchestrationStatus,
      task: ledger?.failedChecks.includes(i) ? 'Built, but the project checks still failed' : ledger?.done.includes(i) ? 'Built, checks pass' : i === current ? `Pass ${(ledger?.attempts[i] ?? 0) + 1}` : 'Not started yet',
      model: ''
    }))
    const own = ofStep(implement, loopRun)
    const name = ledger && current >= 0 ? `${implement.title} · slice ${current + 1} of ${ledger.items.length}` : implement.title
    stages.push(stage(implement.id, 'IMPLEMENT', name, 'implement', ledger ? { ...own, task: `${ledger.done.length} of ${ledger.items.length} slices built` } : own, helpers))
  }
  // 3. Verify: the loop, and under it the checks of its latest round.
  const verify = spine.find((s) => s.kind === 'loop' && (s.steps ?? []).some((c) => c.id === 'baseline')) ?? spine.find((s) => s.kind === 'loop' && s.id !== 'build')
  if (verify) {
    const round = latestRound(verify.id)
    // Reviewers that run as a group are drawn one by one, like the other checks.
    const checks = (verify.steps ?? []).flatMap((c) => (c.kind === 'parallel' ? (c.steps ?? []).map((g) => ({ ...g, at: `${c.id}/${g.id}` })) : [{ ...c, at: c.id }]))
    const children = checks.map((c) => {
      const path = `${verify.id}#${Math.max(1, round)}/${c.at}`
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
    const stepEnd = s.finishedAt ?? end
    return { id: s.path, name: stepLabel(s).slice(0, 60), depth: nested ? 1 : 0, start, duration: s.startedAt ? Math.max(0.1, (stepEnd - s.startedAt) / 1000) : 0.1, ...(s.status === 'running' ? { running: true } : {}) }
  })

  const owner = ownerOf(new Set(nodes.map((n) => n.id)), 'task')
  const totals = { tokens: 0, cost: 0 }
  const usage = new Map<string, OrchestrationUsage>()
  for (const s of leavesWithUsage(run?.stepRuns ?? [])) {
    const u = s.usage!
    const id = owner(s.path)
    const sum = usage.get(id) ?? { input: 0, output: 0, cached: 0, cost: 0 }
    sum.input += u.inputTokens
    sum.output += u.outputTokens
    sum.cached += u.cacheReadTokens ?? 0
    sum.cost += u.costUsd ?? 0
    usage.set(id, sum)
    totals.tokens += u.inputTokens + u.outputTokens
    totals.cost += u.costUsd ?? 0
  }
  for (const n of nodes) {
    const u = usage.get(n.id)
    if (!u) continue
    const own = byPath.get(n.id)
    n.usage = own?.startedAt !== undefined && own.finishedAt !== undefined ? { ...u, seconds: Math.max(0, (own.finishedAt - own.startedAt) / 1000) } : u
  }
  const events = run ? eventsOf(run, owner, spine, end) : []
  return { rootId: 'task', nodes, rows, events, runSeconds, totals }
}

const OPEN_RUN: readonly Run['status'][] = ['running', 'awaiting-approval']

/**
 * When the run's clock stops: its end once it ended, else now. A run without a status (an older record) has ended once none of
 * its steps is still open, so a task blocked yesterday does not show a clock of a whole day.
 */
function runEnd(run: NonNullable<OrchestrationInput['run']>, now: number): number {
  if (run.finishedAt !== undefined) return run.finishedAt
  const steps = run.stepRuns
  const open = run.status !== undefined ? OPEN_RUN.includes(run.status) : steps.length === 0 || steps.some((s) => s.status === 'running' || s.status === 'awaiting-approval' || (s.startedAt !== undefined && s.finishedAt === undefined))
  if (open) return now
  const last = Math.max(run.startedAt, ...steps.map((s) => s.finishedAt ?? s.startedAt ?? run.startedAt))
  return Math.min(now, last)
}

const stepLabel = (s: Pick<StepRun, 'title' | 'iteration'>): string => `${s.title}${s.iteration ? ` · round ${s.iteration}` : ''}`

/** The card a step record belongs to: its own card, else the card of its top-level step (an earlier round, a hidden step), else the task. */
function ownerOf(ids: ReadonlySet<string>, fallback: string): (path: string) => string {
  return (path) => {
    if (ids.has(path)) return path
    const top = path.split(/[/#]/)[0] ?? path
    return ids.has(top) ? top : fallback
  }
}

/**
 * The step records whose usage is their own. A parallel group or a for-each step adds its children's usage to its own record, so
 * a record with children under it is left out; the rest add up to what the run spent.
 */
function leavesWithUsage(steps: readonly StepRun[]): StepRun[] {
  return steps.filter((s) => s.usage && !steps.some((o) => o !== s && (o.path.startsWith(`${s.path}/`) || o.path.startsWith(`${s.path}#`))))
}

const MAX_EVENTS = 200
const ROUND_PATH = /^([^#/]+)#(\d+)\//

/**
 * The Events tab: when each step started, waited, ended, failed or was skipped, and when a loop began another round. Built from the
 * step records the page already has (no polling of the event log). Error text is the engine's own, capped to one line.
 */
function eventsOf(run: NonNullable<OrchestrationInput['run']>, owner: (path: string) => string, spine: readonly PlannedStep[], end: number): OrchestrationEvent[] {
  const last = Math.max(0, (end - run.startedAt) / 1000)
  const at = (ms: number): number => Math.min(last, Math.max(0, (ms - run.startedAt) / 1000))
  const steps = [...run.stepRuns].sort((a, b) => (a.startedAt ?? a.finishedAt ?? 0) - (b.startedAt ?? b.finishedAt ?? 0))
  const rounds = new Set<string>()
  const out: OrchestrationEvent[] = []
  for (const s of steps) {
    const nodeId = owner(s.path)
    // The card's name is the line's first column: a step on its own card says only what happened (and its round), one shown on
    // another card (an earlier round, a hidden step) names itself.
    const who = nodeId === s.path ? (s.iteration ? `Round ${s.iteration}` : '') : stepLabel(s)
    const say = (verb: string): string => (who ? `${who} ${verb}` : `${verb.charAt(0).toUpperCase()}${verb.slice(1)}`)
    const round = ROUND_PATH.exec(s.path)
    if (round && s.startedAt !== undefined && Number(round[2]) > 1 && !rounds.has(`${round[1]}#${round[2]}`)) {
      rounds.add(`${round[1]}#${round[2]}`)
      const loop = spine.find((p) => p.id === round[1])?.title ?? round[1]
      out.push({ id: `${s.path}:round`, at: at(s.startedAt), nodeId, kind: 'retry', text: `${loop}: round ${round[2]} started` })
    }
    if (s.startedAt !== undefined) out.push({ id: `${s.path}:start`, at: at(s.startedAt), nodeId, kind: 'info', text: say(`started${s.model ? ` on ${s.model}` : ''}`) })
    const when = s.finishedAt ?? s.startedAt
    if (when === undefined) continue
    const took = s.startedAt !== undefined && s.finishedAt !== undefined ? ` in ${secondsLabel((s.finishedAt - s.startedAt) / 1000)}` : ''
    if (s.status === 'succeeded') out.push({ id: `${s.path}:end`, at: at(when), nodeId, kind: 'info', text: say(`finished${took}${s.usage?.costUsd ? ` · $${s.usage.costUsd.toFixed(2)}` : ''}`) })
    else if (s.status === 'failed') out.push({ id: `${s.path}:end`, at: at(when), nodeId, kind: 'error', text: say(`failed${s.error ? `: ${line(s.error, 160)}` : ''}`) })
    else if (s.status === 'cancelled') out.push({ id: `${s.path}:end`, at: at(when), nodeId, kind: 'error', text: say('was stopped') })
    else if (s.status === 'skipped') out.push({ id: `${s.path}:end`, at: at(when), nodeId, kind: 'info', text: say(`skipped${s.skipReason ? `: ${line(s.skipReason, 120)}` : ''}`) })
    else if (s.status === 'awaiting-approval') out.push({ id: `${s.path}:wait`, at: at(when), nodeId, kind: 'info', text: say('waits for you') })
  }
  return out.slice(-MAX_EVENTS)
}

/** One repeated failure in words: what happened, where, and how many runs it hit (ADR-0124). The message is the engine's own, already scrubbed and capped. */
export function describeFailurePattern(pattern: FailurePattern): { title: string; detail: string } {
  const where = pattern.stepTitle ? ` at "${pattern.stepTitle.slice(0, 80)}"` : ''
  return { title: `${FAILURE_KIND_LABEL[pattern.kind]}${where}`, detail: `${pattern.runs.length} runs · ${pattern.message.slice(0, 200)}` }
}
