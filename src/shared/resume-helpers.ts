import type { Step, StepRun } from './domain'

/**
 * Where a resumed run goes on (ADR-0113). Zod-free and Node-free: the engine decides with these functions and the renderer
 * shows the same answer on the Resume button, so what the button says is what the run does.
 */

export const DEFAULT_LOOP_PASSES = 3

/** How many rounds a loop may run in one go: its own limit, or three. A resume starts the count again (ADR-0113). */
export const loopPasses = (step: Pick<Step, 'maxIterations'>): number => step.maxIterations ?? DEFAULT_LOOP_PASSES

/** A step that finished well, or was left out on purpose: it is not run again. */
export const isDone = (run: Pick<StepRun, 'status'> | undefined): boolean => run?.status === 'succeeded' || run?.status === 'skipped'

/** The records of the step at `path` and of everything inside it (a loop's rounds `path#2/…`, a group's children `path/…`). */
export const seedsUnder = (stepRuns: readonly StepRun[], path: string): StepRun[] =>
  stepRuns.filter((s) => s.path === path || s.path.startsWith(`${path}#`) || s.path.startsWith(`${path}/`))

/**
 * How many rounds of the loop at `path` an earlier run finished, counted from the first. A round is finished when every step of
 * the body has a record that succeeded or was skipped; a round that stopped half way, or never started, is not. The resumed loop
 * goes on at the round after these.
 */
export function finishedRounds(body: readonly Step[], path: string, stepRuns: readonly StepRun[]): number {
  if (body.length === 0) return 0
  const byPath = new Map(stepRuns.map((s) => [s.path, s]))
  let rounds = 0
  while (body.every((s) => isDone(byPath.get(`${path}#${rounds + 1}/${s.id}`)))) rounds++
  return rounds
}

export interface ResumePoint {
  stepId: string
  title: string
  kind: Step['kind']
  /** A loop: the round the resume goes on at, and the last of its own limit. A verified loop may go a few rounds past it (ADR-0155, ADR-0175). */
  round?: number
  lastRound?: number
}

/**
 * The first top-level step a resume does not copy: the one that failed or was cancelled, or the next one when the run stopped
 * between steps. `undefined` when every step finished, so there is nothing to resume.
 */
export function resumePoint(steps: readonly Step[], stepRuns: readonly StepRun[]): ResumePoint | undefined {
  // A route sent the run back and a later visit (`id@2`) is the one that stopped (ADR-0144): the resume goes on there.
  const revisit = stepRuns.find((r) => /^[^/#]+@\d+$/.test(r.path) && (r.status === 'failed' || r.status === 'cancelled'))
  const again = revisit ? steps.find((s) => s.id === revisit.stepId) : undefined
  if (again) return { stepId: again.id, title: again.title, kind: again.kind }
  for (const step of steps) {
    if (isDone(stepRuns.find((r) => r.path === step.id && r.stepId === step.id))) continue
    const point: ResumePoint = { stepId: step.id, title: step.title, kind: step.kind }
    if (step.kind !== 'loop') return point
    const round = finishedRounds(step.steps ?? [], step.id, stepRuns) + 1
    return { ...point, round, lastRound: round + loopPasses(step) - 1 }
  }
  return undefined
}

/** Where the run goes on, in words: the step, and for a loop that went through rounds the round. */
export function describeResumePlace(point: ResumePoint): string {
  return point.round !== undefined && point.round > 1 ? `${point.title}, round ${point.round}` : point.title
}

/** The Resume button's words: where the run goes on. */
export function describeResumePoint(point: ResumePoint | undefined): string {
  return point ? `Continue from ${describeResumePlace(point)}` : 'Resume'
}
