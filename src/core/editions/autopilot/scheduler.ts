import { DEPENDENCY_CONFIRMED_LABEL, judgeDependencies, mergeDependencyNames, parseDependencies, waitsInLoop, dependencyQuestion, type DependencyLookup } from '@autopilot/shared/dependencies'
import { conceptualScope, scopeQuestion } from '@autopilot/shared/scope'
import { planBatch } from '@autopilot/shared/projection'
import { expectedBefore, mayMove, stateFor } from '@autopilot/shared/state-map'
import { PREREQUISITE_LABEL } from '@autopilot/shared/prerequisites'
import { holdNote, startFailureCause, type Holds } from '@autopilot/shared/shared-cause'
import type { TaskRow, TaskSize } from '@autopilot/shared/types'
import type { JudgePort, QuotaPort, RunPort, SourceTask, TaskSourcePort, TaskStorePort } from './ports'

/** The task's link in its source, kept on the row when it is an https address: a follow-up written to another tool names it (ADR-0136). */
const taskUrl = (task: SourceTask): { url?: string } => (/^https:\/\/\S+$/.test(task.url) && task.url.length <= 2000 ? { url: task.url } : {})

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
  deferred: { projectId: string; taskId: string; reason: 'does-not-fit' | 'no-slot' | 'too-big' | 'dependency' }[]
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
  /** The queue's waiting on a cause every task shares (ADR-0174). */
  holds?: Holds
  /** A run could not start for such a cause: the task goes back to the queue instead of being blocked. */
  onStartHeld?(row: TaskRow, reason: string): Promise<void>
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

  /**
   * ADR-0139. For each fresh task that names what it depends on: look each one up in the task's source, then
   * - let it go, with a fixed-wording note for the pull request, when every dependency is somewhere the app cannot improve on;
   * - hold it back (queued, with the reason) while a dependency is going on or is ready and will be run first;
   * - ask the person when a dependency cannot be found, is blocked, or waits for a task that waits for this one.
   * A task the person already answered, or that carries the confirming label, is not looked at.
   */
  async function gateDependencies(input: {
    projectId: string
    config: Awaited<ReturnType<TaskStorePort['getConfig']>>
    source: TaskSourcePort
    fresh: SourceTask[]
    ready: SourceTask[]
    rows: TaskRow[]
    evaluation: Evaluation
  }): Promise<{ passed: SourceTask[]; notes: Map<string, string[]> }> {
    const { projectId, config, source, fresh, ready, rows, evaluation } = input
    const passed: SourceTask[] = []
    const notes = new Map<string, string[]>()
    if (!source.resolveDependency) return { passed: fresh, notes }
    const lower = (v: string): string => v.trim().toLowerCase()
    const readyStates = new Set(config.readyStates.map(lower))
    const doneStates = (['merged-integration', 'promoted'] as const).flatMap((e) => stateFor(e, config.stateMap) ?? [])
    const inQueue = new Set(ready.map((t) => t.id))
    const byId = new Map(rows.map((r) => [r.taskId, r]))
    const save = (task: SourceTask, patch: Partial<TaskRow>): Promise<TaskRow | void> =>
      deps.store.upsertTask({ projectId, taskId: task.id, title: task.title, ref: task.ref, ...taskUrl(task), phase: 'queued', ...patch } as TaskRow).catch((error: unknown) => {
        evaluation.notes.push(`${task.id}: ${error instanceof Error ? error.message : 'the task could not be saved'}`.slice(0, 300))
      })

    const waiting = new Map<string, { task: SourceTask; on: string[]; ids: string[]; reason: string }>()
    for (const task of fresh) {
      const skip = byId.get(task.id)?.prerequisite !== undefined || byId.get(task.id)?.scopeAsked === true || (task.labels ?? []).some((l) => l.trim().toLowerCase() === DEPENDENCY_CONFIRMED_LABEL)
      // The text of the task, and what the tracker itself records as blocking it (a relation): both count.
      const names = skip ? [] : mergeDependencyNames(parseDependencies(task.text, task.labels), (await source.declaredDependencies?.(task).catch(() => [] as string[])) ?? [])
      if (names.length === 0) {
        passed.push(task)
        continue
      }
      const lookups: DependencyLookup[] = []
      let unreadable = false
      for (const name of names) {
        const found = await source.resolveDependency(task, name).catch(() => 'failed' as const)
        if (found === 'failed') {
          unreadable = true
          break
        }
        if (!found) continue // this source cannot look a link up: that one is not checked
        if (!found.found) {
          lookups.push({ name, found: false, state: '', ready: false, inQueue: false })
          continue
        }
        const row = byId.get(found.id)
        lookups.push({ name: found.title ? (/^[0-9a-f]{32}$/i.test(name) ? found.title : `${name} ${found.title}`.slice(0, 150)) : name, found: true, id: found.id, state: found.state, ready: readyStates.has(lower(found.state)), inQueue: inQueue.has(found.id), ...(row ? { phase: row.held && row.phase === 'paused' ? 'working' : row.phase } : {}), doneStates })
      }
      if (unreadable) {
        // Going on without knowing is how a task got built on a base that lacked its dependency: hold it, try again next time.
        await save(task, { reason: 'Could not check what this task depends on. Trying again at the next evaluation.' })
        evaluation.notes.push(`${task.id}: what it depends on could not be read, so it was held back.`)
        evaluation.deferred.push({ projectId, taskId: task.id, reason: 'dependency' })
        continue
      }
      const verdict = judgeDependencies(lookups)
      if (verdict.kind === 'go') {
        passed.push(task)
        if (verdict.notes.length) notes.set(task.id, verdict.notes)
      } else if (verdict.kind === 'wait') {
        waiting.set(task.id, { task, on: verdict.on, ids: lookups.flatMap((l) => (l.id && (l.inQueue || l.phase === 'working' || l.phase === 'waiting-checks') ? [l.id] : [])), reason: verdict.reason })
      } else {
        const asked = await deps.store.upsertTask({ projectId, taskId: task.id, title: task.title, ref: task.ref, ...taskUrl(task), phase: 'working', scopeAsked: true, reason: undefined })
        await (deps.onNeedsAnswer ?? deps.onStartFailure)(asked, verdict.question)
        evaluation.notes.push(`${task.id}: waiting for your answer about what it depends on.`)
      }
    }
    // Two tasks that wait for each other would wait for ever: that is a question, not a silent wait.
    const graph = new Map([...waiting].map(([id, w]) => [id, w.ids]))
    for (const [id, w] of waiting) {
      if (waitsInLoop(id, graph)) {
        const asked = await deps.store.upsertTask({ projectId, taskId: id, title: w.task.title, ref: w.task.ref, ...taskUrl(w.task), phase: 'working', scopeAsked: true, reason: undefined })
        await (deps.onNeedsAnswer ?? deps.onStartFailure)(asked, dependencyQuestion(`"${w.on.join('", "').slice(0, 120)}" and this task wait for each other`))
        evaluation.notes.push(`${id}: it and what it depends on wait for each other.`)
        continue
      }
      await save(w.task, { reason: w.reason })
      evaluation.notes.push(`${id}: ${w.reason}`)
      evaluation.deferred.push({ projectId, taskId: id, reason: 'dependency' })
    }
    return { passed, notes }
  }

  const evaluateOnce = async (): Promise<Evaluation> => {
    const evaluation: Evaluation = { at: now(), remaining: null, fits: 0, of: 0, started: [], deferred: [], notes: [] }
    if (deps.paused()) {
      evaluation.notes.push('Autonomy is paused, so nothing was started.')
      return (last = evaluation)
    }
    const [history, remaining, resetAt] = await Promise.all([deps.store.history(), deps.quota.remaining().catch(() => null), deps.quota.resetAt().catch(() => undefined)])
    evaluation.remaining = remaining
    if (resetAt !== undefined) evaluation.resetAt = resetAt

    interface Candidate { projectId: string; task: SourceTask; size: TaskSize; attempt?: number; scopeAsked?: boolean; notes?: string[]; baseBranch?: string; prerequisite?: TaskRow['prerequisite']; acceptedChecks?: TaskRow['acceptedInherited']; messages?: string[] }
    const perProject: Candidate[][] = []
    let reserve = 0
    for (const projectId of await deps.store.projectIds()) {
      const config = await deps.store.getConfig(projectId)
      if (!config.enabled) continue
      reserve = Math.max(reserve, config.reserveFraction)
      const held = deps.holds?.of(projectId)
      if (held) {
        const note = holdNote(held)
        if (!evaluation.notes.includes(note)) evaluation.notes.push(note)
        continue
      }
      const rows = await deps.store.tasks(projectId)
      const active = rows.filter((r) => r.phase === 'working' || (r.phase === 'waiting-checks' && (!config.experiments.freeSlotWhileChecking || r.fixFinished === false))).length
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
      // The tasks the app made to put a check of the base right come first, and have no tracker: they are rows, not source tasks (ADR-0150).
      const prerequisites: SourceTask[] = rows
        .filter((r) => r.prerequisite && r.phase === 'queued')
        .map((r) => ({ id: r.taskId, ref: undefined as unknown as SourceTask['ref'], title: r.title, url: '', text: '', labels: [PREREQUISITE_LABEL] }))
      ready = [...prerequisites, ...ready]
      const known = new Map(rows.map((r) => [r.taskId, r]))
      const fresh = ready.filter((t) => {
        const row = known.get(t.id)
        return !row || row.phase === 'queued'
      })
      // What a task depends on is looked up before anything is spent on it (ADR-0139): the app runs the dependency first, asks only when
      // it cannot go ahead by itself, and writes down what it found so the pull request says on what the work stood.
      const gated = await gateDependencies({ projectId, config, source, fresh, ready, rows, evaluation })
      const chosen: Candidate[] = []
      for (const task of gated.passed.slice(0, Number.isFinite(slots) ? slots : gated.passed.length)) {
        const size =
          known.get(task.id)?.size ??
          (await deps.judge.sizeOf(task).catch((error: unknown) => {
            evaluation.notes.push(`${task.id}: the size could not be judged (${error instanceof Error ? error.message.slice(0, 160) : 'an error'}), so it is planned as L. Set the size on the task page if that is wrong.`)
            return 'L' as const
          }))
        const attempt = known.get(task.id)?.attempt
        const notes = gated.notes.get(task.id)
        const baseBranch = known.get(task.id)?.baseBranch
        const prerequisite = known.get(task.id)?.prerequisite
        const accepted = known.get(task.id)?.acceptedInherited
        const messages = known.get(task.id)?.messages
        chosen.push({ projectId, task, size, ...(prerequisite ? { prerequisite } : {}), ...(accepted?.length ? { acceptedChecks: accepted } : {}), ...(attempt ? { attempt } : {}), ...(known.get(task.id)?.scopeAsked ? { scopeAsked: true } : {}), ...(notes?.length ? { notes } : {}), ...(baseBranch ? { baseBranch } : {}), ...(messages?.length ? { messages } : {}) })
      }
      if (chosen.length) perProject.push(chosen)
      // The ones past the limit of active tasks are not looked at this time: say how many wait and why, so a short list is not a mystery.
      if (Number.isFinite(slots) && gated.passed.length > chosen.length) {
        const waiting = gated.passed.length - chosen.length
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
        await deps.store.upsertTask({ projectId: c.projectId, taskId: c.task.id, title: c.task.title, ref: c.task.ref, ...taskUrl(c.task), phase: 'blocked', size: c.size, blockedAt: now(), reason: 'This task is estimated to use more than a whole allowance window, so waiting will not help. Split it into smaller tasks, then resume it.' }).catch(() => undefined)
        evaluation.deferred.push({ projectId: c.projectId, taskId: c.task.id, reason: 'too-big' })
        continue
      }
      if (!chosen.has(key(c))) {
        await deps.store.upsertTask({ projectId: c.projectId, taskId: c.task.id, title: c.task.title, ref: c.task.ref, ...taskUrl(c.task), phase: 'queued', size: c.size, reason: WAITING }).catch((error: unknown) => {
          evaluation.notes.push(`${c.task.id}: ${error instanceof Error ? error.message : 'the task could not be saved'}`.slice(0, 300))
        })
        evaluation.deferred.push({ projectId: c.projectId, taskId: c.task.id, reason: 'does-not-fit' })
        continue
      }
      // A task that could not start a moment ago said why the ones behind it cannot either.
      if (deps.holds?.of(c.projectId)) continue
      const config = await deps.store.getConfig(c.projectId)
      // Asked once: after the person pressed Resume the task goes ahead as written. Nothing is started and no allowance is used.
      const concept = c.scopeAsked ? undefined : conceptualScope(`${c.task.title}\n${c.task.text}`, c.task.labels)
      if (concept) {
        const asked = await deps.store.upsertTask({ projectId: c.projectId, taskId: c.task.id, title: c.task.title, ref: c.task.ref, ...taskUrl(c.task), phase: 'working', size: c.size, scopeAsked: true, reason: undefined })
        await (deps.onNeedsAnswer ?? deps.onStartFailure)(asked, scopeQuestion(concept))
        evaluation.notes.push(`${c.task.id}: waiting for your answer on what to build.`)
        continue
      }
      const used = (await deps.quota.used().catch(() => null)) ?? undefined
      const row = await deps.store.upsertTask({ projectId: c.projectId, taskId: c.task.id, title: c.task.title, ref: c.task.ref, ...taskUrl(c.task), phase: 'working', size: c.size, reason: undefined, ...(used !== undefined ? { usedAtStart: used } : {}) })
      try {
        const source = deps.source(c.projectId)
        const taken = stateFor('taken', config.stateMap)
        // A task the app made has no place in a tracker: nothing is moved or read there.
        if (source && taken && !c.prerequisite) {
          const current = await source.currentState(c.task).catch(() => undefined)
          if (mayMove(current, expectedBefore('taken', config.stateMap, config.readyStates))) {
            await source.moveTo(c.task, taken)
            await deps.store.upsertTask({ projectId: c.projectId, taskId: c.task.id, title: c.task.title, ref: c.task.ref, ...taskUrl(c.task), phase: 'working', agentState: taken })
          }
        }
        const { runId } = await deps.runs.start({ projectId: c.projectId, config, task: c.task, size: c.size, ...(c.prerequisite ? { prerequisite: c.prerequisite.check } : {}), ...(c.acceptedChecks?.length ? { acceptedChecks: c.acceptedChecks } : {}), ...(c.attempt ? { attempt: c.attempt } : {}), ...(c.notes?.length ? { notes: c.notes } : {}), ...(c.baseBranch ? { baseBranch: c.baseBranch } : {}), ...(c.messages ? { messages: c.messages } : {}) })
        await deps.store.upsertTask({ projectId: c.projectId, taskId: c.task.id, title: c.task.title, ref: c.task.ref, ...taskUrl(c.task), phase: 'working', runId })
        evaluation.started.push({ projectId: c.projectId, taskId: c.task.id })
      } catch (error) {
        const reason = (error instanceof Error ? error.message : 'The run could not start.').slice(0, 500)
        const code = (error as { code?: unknown } | null)?.code
        const scope = deps.holds && deps.onStartHeld ? startFailureCause(typeof code === 'string' ? code : undefined, reason) : undefined
        if (!scope) {
          await deps.onStartFailure(row, reason)
          continue
        }
        deps.holds?.set(scope, c.projectId, reason)
        const note = holdNote(reason.slice(0, 300))
        if (!evaluation.notes.includes(note)) evaluation.notes.push(note)
        await deps.onStartHeld?.(row, reason)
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
