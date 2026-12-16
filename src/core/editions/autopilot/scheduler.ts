import { conceptualScope, scopeQuestion } from '@autopilot/shared/scope'
import { planBatch } from '@autopilot/shared/projection'
import { expectedBefore, mayMove, stateFor } from '@autopilot/shared/state-map'
import type { TaskRow, TaskSize } from '@autopilot/shared/types'
import type { JudgePort, QuotaPort, RunPort, SourceTask, TaskSourcePort, TaskStorePort } from './ports'

/**
 * The global evaluation (ADR-0099): looks at every project's ready tasks once, sizes them, asks how much of the allowance window
 * is left, and starts the ones that fit, in the source's order, skipping a big one to fit a smaller one behind it. It runs at
 * start, on a timer, and whenever a task ends; with nothing that fits it waits for the window to reset.
 */

export interface Evaluation {
  at: number
  /** What is left of the tightest window, 0..1; `null` when no provider reports one. */
  remaining: number | null
  resetAt?: number
  /** "3 of 5 fit". */
  fits: number
  of: number
  started: { projectId: string; taskId: string }[]
  deferred: { projectId: string; taskId: string; reason: 'does-not-fit' | 'no-slot' | 'too-big' }[]
  /** Why nothing was looked at, or what went wrong for one project. */
  notes: string[]
}

export interface SchedulerDeps {
  store: TaskStorePort
  source(projectId: string): TaskSourcePort | undefined
  judge: JudgePort
  quota: QuotaPort
  runs: RunPort
  paused(): boolean
  now?(): number
  /** The run could not start (a missing key, no integration branch…): the task is blocked with this reason. */
  onStartFailure(row: TaskRow, reason: string): Promise<void>
  /** A task that may only ask for a concept: it is blocked with a question before any run starts, and a Resume answers it. */
  onNeedsAnswer?(row: TaskRow, reason: string): Promise<void>
}

export interface Scheduler {
  evaluate(): Promise<Evaluation>
  last(): Evaluation | undefined
}

const WAITING = 'Waiting for room in the allowance window.'
const MAX_TITLE = 200

/**
 * A title from a tracker is hostile text (AGENTS.md): control characters, bidi overrides and zero-width characters are dropped, and it is
 * cut to what the store accepts, so one odd task can neither reach a commit subject nor stop the others from being looked at.
 */
export function cleanTitle(title: string): string {
  // eslint-disable-next-line no-control-regex
  const text = title.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]+/g, ' ').replace(/\s+/g, ' ').trim()
  const cut = text.length > MAX_TITLE ? `${text.slice(0, MAX_TITLE - 1)}…` : text
  return cut || 'Untitled task'
}

export function createScheduler(deps: SchedulerDeps): Scheduler {
  const now = deps.now ?? Date.now
  let last: Evaluation | undefined
  let running: Promise<Evaluation> | undefined

  const evaluateOnce = async (): Promise<Evaluation> => {
    const evaluation: Evaluation = { at: now(), remaining: null, fits: 0, of: 0, started: [], deferred: [], notes: [] }
    if (deps.paused()) {
      evaluation.notes.push('Autonomy is paused, so nothing was started.')
      return (last = evaluation)
    }
    const [history, remaining, resetAt] = await Promise.all([deps.store.history(), deps.quota.remaining().catch(() => null), deps.quota.resetAt().catch(() => undefined)])
    evaluation.remaining = remaining
    if (resetAt !== undefined) evaluation.resetAt = resetAt

    interface Candidate { projectId: string; task: SourceTask; size: TaskSize; attempt?: number; scopeAsked?: boolean; baseBranch?: string }
    const perProject: Candidate[][] = []
    let reserve = 0
    for (const projectId of await deps.store.projectIds()) {
      const config = await deps.store.getConfig(projectId)
      if (!config.enabled) continue
      reserve = Math.max(reserve, config.reserveFraction)
      const rows = await deps.store.tasks(projectId)
      const active = rows.filter((r) => r.phase === 'working' || r.phase === 'waiting-checks').length
      const slots = config.maxActiveTasks === null ? Number.POSITIVE_INFINITY : config.maxActiveTasks - active
      if (slots <= 0) continue
      const source = deps.source(projectId)
      if (!source) continue
      let ready: SourceTask[]
      try {
        ready = (await source.listReady()).map((t) => ({ ...t, title: cleanTitle(t.title) }))
      } catch (error) {
        evaluation.notes.push(`${projectId}: ${error instanceof Error ? error.message : 'the source could not be read'}`.slice(0, 300))
        continue
      }
      const known = new Map(rows.map((r) => [r.taskId, r]))
      const fresh = ready.filter((t) => {
        const row = known.get(t.id)
        return !row || row.phase === 'queued'
      })
      const chosen: Candidate[] = []
      for (const task of fresh.slice(0, Number.isFinite(slots) ? slots : fresh.length)) {
        const size =
          known.get(task.id)?.size ??
          (await deps.judge.sizeOf(task).catch((error: unknown) => {
            evaluation.notes.push(`${task.id}: the size could not be judged (${error instanceof Error ? error.message.slice(0, 160) : 'an error'}), so it is planned as L. Set the size on the task page if that is wrong.`)
            return 'L' as const
          }))
        const attempt = known.get(task.id)?.attempt
        const baseBranch = known.get(task.id)?.baseBranch
        chosen.push({ projectId, task, size, ...(attempt ? { attempt } : {}), ...(known.get(task.id)?.scopeAsked ? { scopeAsked: true } : {}), ...(baseBranch ? { baseBranch } : {}) })
      }
      if (chosen.length) perProject.push(chosen)
      // The ones past the limit of active tasks are not looked at this time: say how many wait and why, so a short list is not a mystery.
      if (Number.isFinite(slots) && fresh.length > chosen.length) {
        const waiting = fresh.length - chosen.length
        evaluation.notes.push(`${projectId}: ${waiting} ready ${waiting === 1 ? 'task waits' : 'tasks wait'} for a free slot (the limit is ${config.maxActiveTasks} at a time).`)
      }
    }
    if (remaining === null && perProject.length > 0) evaluation.notes.push('The allowance window is unknown, so only the limit of active tasks holds the work back.')

    // Round robin across projects, so one busy project does not take the whole window.
    const ordered: Candidate[] = []
    for (let i = 0; perProject.some((list) => i < list.length); i++) for (const list of perProject) if (list[i]) ordered.push(list[i] as Candidate)
    const key = (c: Candidate): string => `${c.projectId}|${c.task.id}`
    const plan = planBatch({ tasks: ordered.map((c) => ({ id: key(c), size: c.size })), remaining, reserveFraction: reserve, history, slots: null })
    evaluation.fits = plan.fits
    evaluation.of = plan.of
    const chosen = new Set(plan.selected)

    const tooBig = new Set(plan.deferred.filter((d) => d.reason === 'too-big').map((d) => d.id))
    for (const c of ordered) {
      if (tooBig.has(key(c))) {
        // Never fits, however long it waits: say so and ask for it to be split, instead of waiting for ever.
        await deps.store.upsertTask({ projectId: c.projectId, taskId: c.task.id, title: c.task.title, ref: c.task.ref, phase: 'blocked', size: c.size, blockedAt: now(), reason: 'This task is estimated to use more than a whole allowance window, so waiting will not help. Split it into smaller tasks, then resume it.' }).catch(() => undefined)
        evaluation.deferred.push({ projectId: c.projectId, taskId: c.task.id, reason: 'too-big' })
        continue
      }
      if (!chosen.has(key(c))) {
        await deps.store.upsertTask({ projectId: c.projectId, taskId: c.task.id, title: c.task.title, ref: c.task.ref, phase: 'queued', size: c.size, reason: WAITING }).catch((error: unknown) => {
          evaluation.notes.push(`${c.task.id}: ${error instanceof Error ? error.message : 'the task could not be saved'}`.slice(0, 300))
        })
        evaluation.deferred.push({ projectId: c.projectId, taskId: c.task.id, reason: 'does-not-fit' })
        continue
      }
      const config = await deps.store.getConfig(c.projectId)
      // Asked once: after the person pressed Resume the task goes ahead as written. Nothing is started and no allowance is used.
      const concept = c.scopeAsked ? undefined : conceptualScope(`${c.task.title}\n${c.task.text}`, c.task.labels)
      if (concept) {
        const asked = await deps.store.upsertTask({ projectId: c.projectId, taskId: c.task.id, title: c.task.title, ref: c.task.ref, phase: 'working', size: c.size, scopeAsked: true, reason: undefined })
        await (deps.onNeedsAnswer ?? deps.onStartFailure)(asked, scopeQuestion(concept))
        evaluation.notes.push(`${c.task.id}: waiting for your answer on what to build.`)
        continue
      }
      const used = (await deps.quota.used().catch(() => null)) ?? undefined
      const row = await deps.store.upsertTask({ projectId: c.projectId, taskId: c.task.id, title: c.task.title, ref: c.task.ref, phase: 'working', size: c.size, reason: undefined, ...(used !== undefined ? { usedAtStart: used } : {}) })
      try {
        const source = deps.source(c.projectId)
        const taken = stateFor('taken', config.stateMap)
        if (source && taken) {
          const current = await source.currentState(c.task).catch(() => undefined)
          if (mayMove(current, expectedBefore('taken', config.stateMap, config.readyStates))) {
            await source.moveTo(c.task, taken)
            await deps.store.upsertTask({ projectId: c.projectId, taskId: c.task.id, title: c.task.title, ref: c.task.ref, phase: 'working', agentState: taken })
          }
        }
        const { runId } = await deps.runs.start({ projectId: c.projectId, config, task: c.task, size: c.size, ...(c.attempt ? { attempt: c.attempt } : {}), ...(c.baseBranch ? { baseBranch: c.baseBranch } : {}) })
        await deps.store.upsertTask({ projectId: c.projectId, taskId: c.task.id, title: c.task.title, ref: c.task.ref, phase: 'working', runId })
        evaluation.started.push({ projectId: c.projectId, taskId: c.task.id })
      } catch (error) {
        await deps.onStartFailure(row, (error instanceof Error ? error.message : 'The run could not start.').slice(0, 500))
      }
    }
    return (last = evaluation)
  }

  return {
    // Two evaluations never overlap: a second call while one runs gets the same answer.
    evaluate() {
      running ??= evaluateOnce().finally(() => {
        running = undefined
      })
      return running
    },
    last: () => last
  }
}
