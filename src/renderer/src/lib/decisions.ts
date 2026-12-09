import type { Run, StepRun } from '@shared/domain'
import type { ApprovalGate, LiveRun } from './runReducer'

/** One thing waiting on a person: a step of a run with an open gate. Carries ids and the step, never rendered text. */
export interface Decision {
  /** `runId:stepPath`, stable while the gate is open. */
  key: string
  runId: string
  factoryId: string
  factoryName: string
  step: StepRun
  gate: ApprovalGate | undefined
  /** When it started waiting; the oldest comes first. */
  since: number
  projectPath?: string
}

/** Every open gate across the live runs, oldest first. */
export function pendingDecisions(live: Readonly<Record<string, LiveRun>>): Decision[] {
  const out: Decision[] = []
  for (const { run, gates } of Object.values(live)) {
    if (run.status !== 'awaiting-approval') continue
    for (const step of run.stepRuns) {
      if (step.status !== 'awaiting-approval') continue
      out.push({
        key: `${run.id}:${step.path}`,
        runId: run.id,
        factoryId: run.factoryId,
        factoryName: run.factoryName,
        step,
        gate: gates[step.path] ?? step.gate,
        since: step.startedAt ?? run.startedAt,
        projectPath: projectPathOf(run)
      })
    }
  }
  return out.sort((a, b) => a.since - b.since || a.key.localeCompare(b.key))
}

function projectPathOf(run: Run): string | undefined {
  return run.factory?.context?.projectPath
}

/** Where the selection goes for a key: j/ArrowDown and k/ArrowUp step (without wrapping), Home and End jump. `undefined` when the key is not ours. */
export function moveSelection(index: number, count: number, key: string): number | undefined {
  if (count === 0) return undefined
  const last = count - 1
  switch (key) {
    case 'j':
    case 'ArrowDown':
      return Math.min(last, index + 1)
    case 'k':
    case 'ArrowUp':
      return Math.max(0, index - 1)
    case 'Home':
      return 0
    case 'End':
      return last
    default:
      return undefined
  }
}

/** After the selected decision is answered and leaves, the neighbour that takes its place (the next one, or the one before the end). */
export function selectionAfterRemoval(keys: readonly string[], removedKey: string, nextKeys: readonly string[]): string | undefined {
  const at = keys.indexOf(removedKey)
  if (at < 0) return nextKeys[0]
  const following = keys.slice(at + 1).find((k) => nextKeys.includes(k))
  if (following) return following
  for (let i = at - 1; i >= 0; i--) {
    const k = keys[i]
    if (k !== undefined && nextKeys.includes(k)) return k
  }
  return undefined
}
