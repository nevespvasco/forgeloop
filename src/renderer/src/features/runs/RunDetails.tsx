import { useState } from 'react'
import { Disclosure } from 'aifactory-ui'
import type { Run } from '@shared/domain'
import { effectiveRunBudget } from '@shared/spend'
import { budgetProgress } from '@/lib/budget'
import { formatDateTime, formatUsage } from '@/lib/format'
import { totalUsage } from '@/lib/runReducer'
import { modelLabelsUsed } from '@/lib/runs'
import { AuditTrail } from '../history/AuditTrail'
import { BudgetMeter } from './BudgetMeter'
import { ComparePanel } from './ComparePanel'
import { ScoresPanel } from './ScoresPanel'
import { WaterfallPanel } from './WaterfallPanel'

/**
 * Everything about a run that is not needed to act on it, behind one line that says what is inside. Closed parts are not mounted: the
 * log can be thousands of events.
 */
export function RunDetails({ run, active, onOpenRun }: { run: Run; active: boolean; onOpenRun(runId: string): void }) {
  // A comparison run was started to be compared, so its table is there at once.
  const [open, setOpen] = useState(run.comparedWith !== undefined)
  const [log, setLog] = useState(false)
  const usage = totalUsage(run)
  const models = modelLabelsUsed(run)
  // The factory limit, lowered by the daily limit for all providers the run froze at start (ADR-0058).
  const budget = budgetProgress(effectiveRunBudget(run.factory.budget, run.dailyLimits), usage)
  return (
    <Disclosure className="run-details" open={open} onOpenChange={setOpen} summary={<>Details: <span className="muted">models, tokens, limit, time per step, full log</span></>}>
      {open ? (
        <div className="run-details__body">
          <ComparePanel run={run} onOpenRun={onOpenRun} />
          <dl className="run-details__facts">
            <div><dt>Started</dt><dd>{formatDateTime(run.startedAt)}</dd></div>
            <div><dt>Tokens</dt><dd className="mono">{formatUsage(usage)}</dd></div>
            <div><dt>Models</dt><dd>{models.length > 0 ? models.join(', ') : 'None yet'}</dd></div>
            {run.baseCommit ? <div><dt>Commit it started from</dt><dd className="mono">{run.baseCommit.slice(0, 7)}</dd></div> : null}
            {run.workspace ? <div><dt>Worked in</dt><dd className="mono">{run.workspace.path}</dd></div> : null}
            {budget ? <div className="run-details__limit"><dt>Limit</dt><dd><BudgetMeter progress={budget} /></dd></div> : null}
          </dl>
          <ScoresPanel run={run} />
          <WaterfallPanel run={run} active={active} />
          <Disclosure open={log} onOpenChange={setLog} summary="Full log">
            {log ? <AuditTrail runId={run.id} refreshKey={`${run.status}:${run.stepRuns.length}`} /> : null}
          </Disclosure>
        </div>
      ) : null}
    </Disclosure>
  )
}
