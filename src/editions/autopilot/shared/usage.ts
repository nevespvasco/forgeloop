import type { RunSummary } from '@shared/domain'
import type { TaskRow } from './types'

/**
 * What the Usage screen draws: spend and tokens per local day over the last days, all together, split into task runs and fix
 * runs, per project and for the tasks that cost most. Pure and zod-free: the services and the mock both call it, and the
 * renderer imports its types. Built from run summaries only (no run is read in full), so it stays cheap with a long history.
 */

/** Days the Usage screen can show; the ranges it offers are cut from these. */
export const USAGE_DAYS = 30
/** Tasks listed by cost. */
export const TOP_TASKS = 8

export interface UsageSeries {
  id: string
  name: string
  /** One entry per day of `UsageHistory.days`. */
  costUsd: number[]
  tokens: number[]
  /** `tokens` split in what was sent and what came back (the cost waterfall draws both). */
  inputTokens: number[]
  outputTokens: number[]
  runs: number[]
}

export interface UsageTask extends UsageSeries {
  projectId: string
  taskId: string
  title: string
  /** What its fix runs cost (failing checks, a review, a merge), over all the days. */
  fixCostUsd: number
}

/** How the loop is doing over the tasks on the board: counts only, from what the app recorded. */
export interface LoopMetrics {
  tasks: number
  merged: number
  blocked: number
  /** Merged with no fix run at all. */
  firstPass: number
  fixRuns: { checks: number; review: number; merge: number }
  /** Tasks whose pull request was held back by a rule or missing evidence is not counted here: that is on the task. */
  highRisk: number
}

export function loopMetrics(rows: readonly Partial<Pick<TaskRow, 'phase' | 'fixAttempts' | 'fixCounts' | 'evidence'>>[]): LoopMetrics {
  const fixRuns = { checks: 0, review: 0, merge: 0 }
  let merged = 0
  let blocked = 0
  let firstPass = 0
  let highRisk = 0
  for (const r of rows) {
    fixRuns.checks += r.fixCounts?.checks ?? 0
    fixRuns.review += r.fixCounts?.review ?? 0
    fixRuns.merge += r.fixCounts?.merge ?? 0
    const done = r.phase === 'merged' || r.phase === 'promoted'
    if (done) merged++
    if (done && (r.fixAttempts ?? 0) === 0) firstPass++
    if (r.phase === 'blocked') blocked++
    if (r.evidence?.[r.evidence.length - 1]?.risk === 'high') highRisk++
  }
  return { tasks: rows.length, merged, blocked, firstPass, fixRuns, highRisk }
}

export interface UsageHistory {
  /** How the loop is doing; absent from histories made before it existed. */
  loop?: LoopMetrics
  /** Local midnights, oldest first; the last one is today. */
  days: number[]
  all: UsageSeries
  /** The runs that did the tasks, and the fix runs of their pull requests: failing checks, a review, a merge. */
  tasks: UsageSeries
  fixes: UsageSeries
  /** Every project that spent something, most first. */
  projects: UsageSeries[]
  /** The tasks that cost most over the days, most first. */
  topTasks: UsageTask[]
}

export type UsageRun = Pick<RunSummary, 'id' | 'startedAt' | 'usage' | 'trigger' | 'projectId' | 'requestId' | 'origin'>

/**
 * A fix run has the same trigger as a task run (`autopilot`), and the board only names the newest one. What every fix run keeps is the
 * pull request it was started from; a task run comes from a task tracker, never from a pull request. `ci` is a fix the shared CI
 * service started without the edition taking it over.
 */
const isFixRun = (run: UsageRun): boolean => run.trigger === 'ci' || (run.origin?.ref.source === 'github' && run.origin.ref.kind === 'pr')

export interface UsageInput {
  runs: readonly UsageRun[]
  rows: readonly (Pick<TaskRow, 'projectId' | 'taskId' | 'title' | 'runId' | 'fixRunId' | 'pullRequest'> & Partial<Pick<TaskRow, 'phase' | 'fixAttempts' | 'fixCounts' | 'evidence' | 'attempt'>>)[]
  projects: readonly { id: string; name: string }[]
  now: number
  days?: number
}

export function localMidnight(at: number): number {
  const day = new Date(at)
  day.setHours(0, 0, 0, 0)
  return day.getTime()
}

/**
 * The request id a task run starts with (the services build it the same way). It is what stops a task from starting twice, so it must
 * not change while the same attempt goes on. A task that goes back in the queue starts a new attempt: without the attempt it would be
 * handed the finished run of the last one and wait for ever (attempt 0 keeps the id runs have always had).
 */
export const taskRequestId = (projectId: string, taskId: string, attempt = 0): string => {
  const suffix = attempt > 0 ? `-a${attempt}` : ''
  return `${`autopilot-${projectId}-${taskId}`.slice(0, 100 - suffix.length)}${suffix}`
}

const finite = (n: unknown): number => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0)

export function usageHistory(input: UsageInput): UsageHistory {
  const count = Math.max(1, Math.min(input.days ?? USAGE_DAYS, 90))
  const today = localMidnight(input.now)
  const days: number[] = []
  for (let back = count - 1; back >= 0; back--) {
    const day = new Date(today)
    day.setDate(day.getDate() - back)
    days.push(localMidnight(day.getTime()))
  }
  const indexOf = new Map(days.map((d, i) => [d, i]))
  const series = (id: string, name: string): UsageSeries => ({ id, name, costUsd: days.map(() => 0), tokens: days.map(() => 0), inputTokens: days.map(() => 0), outputTokens: days.map(() => 0), runs: days.map(() => 0) })
  const add = (s: UsageSeries, at: number, cost: number, tokensIn: number, tokensOut: number): void => {
    s.costUsd[at] = (s.costUsd[at] ?? 0) + cost
    s.tokens[at] = (s.tokens[at] ?? 0) + tokensIn + tokensOut
    s.inputTokens[at] = (s.inputTokens[at] ?? 0) + tokensIn
    s.outputTokens[at] = (s.outputTokens[at] ?? 0) + tokensOut
    s.runs[at] = (s.runs[at] ?? 0) + 1
  }

  // Which task a run belongs to: its own run or fix run on the board, the request id task runs start with, or (for a
  // fix run) the pull request it was started for.
  const byRun = new Map<string, (typeof input.rows)[number]>()
  const byRequest = new Map<string, (typeof input.rows)[number]>()
  const byPull = new Map<string, (typeof input.rows)[number]>()
  for (const row of input.rows) {
    if (row.runId) byRun.set(row.runId, row)
    if (row.fixRunId) byRun.set(row.fixRunId, row)
    for (let a = 0; a <= Math.min(row.attempt ?? 0, 20); a++) byRequest.set(taskRequestId(row.projectId, row.taskId, a), row)
    if (row.pullRequest) byPull.set(`${row.pullRequest.repo}#${row.pullRequest.number}`, row)
  }
  const projectName = new Map(input.projects.map((p) => [p.id, p.name]))

  const all = series('all', 'All runs')
  const tasks = series('tasks', 'Task runs')
  const fixes = series('fixes', 'Fix runs')
  const projects = new Map<string, UsageSeries>()
  const perTask = new Map<string, UsageTask>()

  for (const run of input.runs) {
    const at = indexOf.get(localMidnight(run.startedAt))
    if (at === undefined) continue
    const cost = finite(run.usage?.costUsd)
    const tokensIn = finite(run.usage?.inputTokens)
    const tokensOut = finite(run.usage?.outputTokens)
    add(all, at, cost, tokensIn, tokensOut)
    const isFix = isFixRun(run)
    add(isFix ? fixes : tasks, at, cost, tokensIn, tokensOut)
    const ref = run.origin?.ref
    const pull = ref?.source === 'github' ? `${ref.repo}#${ref.number}` : undefined
    const row = byRun.get(run.id) ?? (run.requestId ? byRequest.get(run.requestId) : undefined) ?? (isFix && pull ? byPull.get(pull) : undefined)
    const projectId = row?.projectId ?? run.projectId
    if (projectId) {
      const project = projects.get(projectId) ?? series(projectId, projectName.get(projectId) ?? 'Removed project')
      projects.set(projectId, project)
      add(project, at, cost, tokensIn, tokensOut)
    }
    if (row) {
      const key = `${row.projectId}/${row.taskId}`
      const task = perTask.get(key) ?? { ...series(key, `${row.taskId} ${row.title}`.slice(0, 120)), projectId: row.projectId, taskId: row.taskId, title: row.title.slice(0, 200), fixCostUsd: 0 }
      perTask.set(key, task)
      add(task, at, cost, tokensIn, tokensOut)
      if (isFix) task.fixCostUsd += cost
    }
  }

  const total = (s: UsageSeries): number => s.costUsd.reduce((a, b) => a + b, 0) * 1e6 + s.tokens.reduce((a, b) => a + b, 0)
  const byTotal = <T extends UsageSeries>(list: Iterable<T>): T[] => [...list].sort((a, b) => total(b) - total(a))
  return { loop: loopMetrics(input.rows), days, all, tasks, fixes, projects: byTotal(projects.values()), topTasks: byTotal(perTask.values()).slice(0, TOP_TASKS) }
}
