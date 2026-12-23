import type { Run } from '@shared/domain'
import { effectiveRunBudget } from '@shared/spend'
import { budgetProgress } from '@/lib/budget'
import { formatDateTime, formatUsage } from '@/lib/format'
import { totalUsage } from '@/lib/runReducer'
import { modelLabelsUsed } from '@/lib/runs'
import { BudgetMeter } from './BudgetMeter'
import { ComparePanel } from './ComparePanel'
import { ScoresPanel } from './ScoresPanel'

/** What a run used and where it worked: nothing here is needed to act on it. */
export function RunDetails({ run, onOpenRun }: { run: Run; onOpenRun(runId: string): void }) {
  const usage = totalUsage(run)
  const models = modelLabelsUsed(run)
  // The factory limit, lowered by the daily limit for all providers the run froze at start (ADR-0058).
  const budget = budgetProgress(effectiveRunBudget(run.factory.budget, run.dailyLimits), usage)
  return (
    <div className="run-view">
      <ComparePanel run={run} onOpenRun={onOpenRun} />
      <dl className="facts">
        <dt>Started</dt><dd>{formatDateTime(run.startedAt)}</dd>
        <dt>Tokens</dt><dd>{formatUsage(usage)}</dd>
        <dt>Models</dt><dd>{models.length > 0 ? models.join(', ') : 'None yet'}</dd>
        {run.baseCommit ? <><dt>Commit it started from</dt><dd className="mono">{run.baseCommit.slice(0, 7)}</dd></> : null}
        {run.workspace ? <><dt>Worked in</dt><dd className="mono">{run.workspace.path}</dd></> : null}
        {budget ? <><dt>Limit</dt><dd><BudgetMeter progress={budget} /></dd></> : null}
      </dl>
      <ScoresPanel run={run} />
    </div>
  )
}
