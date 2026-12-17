import type { Run } from '@shared/domain'
import { BASE_CHECKS_ID, CHECK_NAMES, compareChecks, parseMeasure, type CheckName } from '@shared/base-checks'

/**
 * What a stored run says about checks that fail on the base itself (ADR-0150). Read from the run's own records, never from the task's
 * text: the base was measured before the task changed anything, and the verification compared with it.
 */
export function baseFailuresOfRun(run: Run): { blocking: CheckName[]; measured: CheckName[]; failing: CheckName[] } {
  const root = run.factory.context.projectPath
  const baseRun = run.stepRuns.find((r) => r.stepId === BASE_CHECKS_ID && r.status === 'succeeded')
  const base = baseRun ? parseMeasure(baseRun.output, root) : undefined
  if (!base) return { blocking: [], measured: [], failing: [] }
  const measured = CHECK_NAMES.filter((n) => (base.codes[n] ?? 0) !== 0)
  // The last round of the verification: what it could not make pass because the base fails it too.
  const last = [...run.stepRuns].reverse().find((r) => r.stepId === 'baseline' && r.status === 'succeeded')
  const now = last ? parseMeasure(last.output, root) : undefined
  const compared = now ? compareChecks(now, base) : undefined
  return { blocking: compared?.blockedByBase.map((c) => c.name) ?? [], measured, failing: compared?.failing.map((c) => c.name) ?? [] }
}
