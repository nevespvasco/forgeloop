import type { Run, StepRun } from '@shared/domain'
import { inferGate, type ApprovalGate } from '../../lib/runReducer'
import { isBudgetExceeded } from '../../lib/runs'
import type { TimelineNode } from '../../lib/timeline'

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


/** Steps that only hold others: what they wrote is in the steps inside them. */
const holdsSteps = (step: Pick<StepRun, 'kind'>): boolean => step.kind === 'loop' || step.kind === 'parallel' || step.kind === 'for-each'

/**
 * The step shown beside the list until the person picks one: the one running now, else the one that failed the run, else the last answer.
 * `steps` are in timeline order.
 */
export function followedStep(steps: readonly StepRun[], status: Run['status']): string | undefined {
  const latest = (wanted: StepRun['status']): StepRun | undefined => [...steps].reverse().find((s) => s.status === wanted && !holdsSteps(s))
  return (latest('running') ?? (status === 'failed' ? latest('failed') ?? steps.find((s) => s.status === 'failed') : undefined) ?? latest('succeeded'))?.path
}

/** One line of the flat step list: how deep it is, and the round or item it starts. */
export interface StepLine {
  node: TimelineNode
  depth: number
  heading?: string
  /** The top-level step it belongs to, whose expected models name the steps inside. */
  topPath: string
}

/** A run's steps as flat lines, in the order they are read: a loop or a group, then what is inside it. */
export function stepLines(nodes: readonly TimelineNode[], depth = 0, topPath?: string): StepLine[] {
  return nodes.flatMap((node) => {
    const top = topPath ?? node.stepRun.path
    const word = node.stepRun.kind === 'for-each' ? 'Item' : 'Round'
    return [
      { node, depth, topPath: top },
      ...stepLines(node.children, depth + 1, top),
      ...node.iterations.flatMap((it) => stepLines(it.nodes, depth + 1, top).map((line, i) => (i === 0 ? { ...line, heading: `${word} ${it.iteration}` } : line)))
    ]
  })
}
