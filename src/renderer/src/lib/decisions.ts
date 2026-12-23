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
