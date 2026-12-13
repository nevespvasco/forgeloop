import type { StepKind } from './domain'

/**
 * How long one model call of a step may take on the wall clock (ADR-0125). Zod-free, so the editor and the mock can show it.
 *
 * It is a limit on the whole call, not on silence: the CLI providers already stop after a stretch without output (ADR-0075), but an agent
 * that keeps writing and never gets anywhere is never silent. Writing the change takes longer than reading it, so the two differ.
 */
export const DEFAULT_STEP_TIME_LIMIT_SEC: Partial<Record<StepKind, number>> = {
  plan: 15 * 60,
  review: 15 * 60,
  generate: 60 * 60,
  refine: 60 * 60,
  test: 60 * 60,
  document: 60 * 60,
  custom: 60 * 60
}

/** The step's own `maxDurationSec` wins; without one, a run nobody watches gets the default for the kind, and a watched run has no limit. */
export function stepTimeLimitSec(kind: StepKind, explicit: number | undefined, unattended: boolean): number | undefined {
  if (explicit !== undefined) return explicit
  return unattended ? DEFAULT_STEP_TIME_LIMIT_SEC[kind] : undefined
}

export function describeTimeLimit(seconds: number): string {
  return seconds % 3600 === 0 && seconds >= 3600 ? `${seconds / 3600} h` : seconds % 60 === 0 ? `${seconds / 60} min` : `${seconds} s`
}
