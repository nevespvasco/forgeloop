import type { Run, StepRun } from '@shared/domain'
import { inferGate, type ApprovalGate } from '../../lib/runReducer'
import { isBudgetExceeded } from '../../lib/runs'

/** The task as a heading: its first line that says something. The rest is one press away. */
export function taskTitle(input: string): { title: string; more: boolean } {
  const lines = input.split('\n').map((l) => l.replace(/^#+\s*/, '').trim())
  const title = lines.find((l) => l !== '') ?? ''
  if (!title) return { title: 'Empty task', more: false }
  return { title, more: lines.filter((l) => l !== '').length > 1 || title.length > 140 }
}

/** Steps waiting for an answer, each with what it asks. Parallel steps can wait at the same time. */
export function waitingSteps(steps: readonly StepRun[], gates: Readonly<Record<string, ApprovalGate>>): { step: StepRun; gate: ApprovalGate }[] {
  return steps.filter((s) => s.status === 'awaiting-approval').map((step) => ({ step, gate: gates[step.path] ?? inferGate(step) }))
}

/** A question about a condition or a tool goes on whatever is answered: only the other panels carry their own *Stop run*. */
export function gateCanStop(gate: ApprovalGate): boolean {
  return gate !== 'condition' && gate !== 'command'
}

/** What the card for a run that ended early says first. */
export function failureTitle(run: Pick<Run, 'status' | 'error' | 'stepRuns'>): string {
  if (isBudgetExceeded(run)) return 'The run reached its limit'
  if (run.status === 'cancelled') return 'This run was stopped'
  const failed = [...run.stepRuns].reverse().find((s) => s.status === 'failed' && s.kind !== 'loop' && s.kind !== 'parallel' && s.kind !== 'for-each') ?? run.stepRuns.find((s) => s.status === 'failed')
  return failed ? `“${failed.title}” failed` : 'This run failed'
}

