import type { TaskSize } from './types'
import { TASK_SIZES } from './types'

/**
 * What a task of each size costs, as a fraction of the provider's window (0..1). The starting values are cautious; after a few
 * finished tasks the figures come from this machine's own history (ADR-0099).
 */
export const DEFAULT_SIZE_FRACTION: Record<TaskSize, number> = { S: 0.04, M: 0.1, L: 0.22, XL: 0.4 }

/** Samples before a size trusts its history over the starting value. */
export const MIN_SAMPLES = 3
/** The newest samples used per size. */
export const MAX_SAMPLES = 12
/** A margin on every estimate: the projection must not be the thing that runs the window dry. */
export const SAFETY_FACTOR = 1.15
/** History never lowers an estimate below this share of the cautious start. */
export const MIN_FRACTION_OF_START = 0.25

export type SizeHistory = Partial<Record<TaskSize, number[]>>

/** Adds what a finished task spent (a fraction of the window), keeping the newest samples. */
export function recordSpend(history: SizeHistory, size: TaskSize, fraction: number): SizeHistory {
  if (!Number.isFinite(fraction) || fraction <= 0 || fraction > 1) return history
  const samples = [...(history[size] ?? []), fraction].slice(-MAX_SAMPLES)
  return { ...history, [size]: samples }
}

/** The estimate for a size: the median of the history once there is enough of it, else the cautious start (never below it while learning). */
export function estimateFraction(size: TaskSize, history: SizeHistory): number {
  const samples = history[size] ?? []
  const start = DEFAULT_SIZE_FRACTION[size]
  if (samples.length < MIN_SAMPLES) return start
  const sorted = [...samples].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  const median = sorted.length % 2 ? (sorted[mid] as number) : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2
  // A floor, so a few tiny samples (a failed measurement) cannot make a big task look free.
  return Math.max(median, start * MIN_FRACTION_OF_START)
}

export interface QueuedTask {
  id: string
  size: TaskSize
}

export interface BatchInput {
  /** In the order the source ranks them (priority first). */
  tasks: readonly QueuedTask[]
  /** The part of the tightest window still unused, 0..1. `null` when no window is known: then only the task limit applies. */
  remaining: number | null
  /** Kept back for fixes and comments of pull requests already open. */
  reserveFraction: number
  history: SizeHistory
  /** How many tasks may run at once for the project. `null` is no limit. */
  slots: number | null
}

export interface BatchPlan {
  selected: string[]
  deferred: { id: string; reason: 'does-not-fit' | 'no-slot' | 'too-big' }[]
  /** How much of the window the selected tasks are expected to use. */
  projectedUse: number
  /** "3 of 5 fit": the numbers the Work page shows. */
  fits: number
  of: number
}

/**
 * One global evaluation (ADR-0099): walk the tasks in priority order and take each one whose estimate still fits in what is left
 * after the reserve. A task that does not fit is skipped, not allowed to block a smaller one behind it. Nothing starts that
 * the projection says cannot finish inside the window.
 */
export function planBatch(input: BatchInput): BatchPlan {
  const selected: string[] = []
  const deferred: BatchPlan['deferred'] = []
  let budget = input.remaining === null ? Number.POSITIVE_INFINITY : Math.max(0, input.remaining - input.reserveFraction)
  let used = 0
  for (const task of input.tasks) {
    if (input.slots !== null && selected.length >= input.slots) {
      deferred.push({ id: task.id, reason: 'no-slot' })
      continue
    }
    const cost = estimateFraction(task.size, input.history) * SAFETY_FACTOR
    if (cost <= budget) {
      selected.push(task.id)
      budget -= cost
      used += cost
    } else if (input.remaining !== null && cost > Math.max(0, 1 - input.reserveFraction)) {
      // Larger than a whole window after the reserve: waiting for a reset will never help.
      deferred.push({ id: task.id, reason: 'too-big' })
    } else deferred.push({ id: task.id, reason: 'does-not-fit' })
  }
  return { selected, deferred, projectedUse: used, fits: selected.length, of: input.tasks.length }
}

/** Whether a task that is already running may carry on: it keeps going while the window has any room beyond the reserve. */
export function mayContinue(remaining: number | null, reserveFraction: number): boolean {
  return remaining === null || remaining > reserveFraction
}

export function isTaskSize(value: unknown): value is TaskSize {
  return typeof value === 'string' && (TASK_SIZES as readonly string[]).includes(value)
}
