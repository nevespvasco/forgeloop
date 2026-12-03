import { formatUsd } from '@shared/domain-helpers'
import { formatCount } from '@/lib/format'
import type { BudgetProgress } from '@/lib/budget'

const pct = (ratio: number | undefined): number => Math.min(100, Math.round((ratio ?? 0) * 100))

/** A bar with `role="meter"`; drawn by hand so its colour can follow the budget level in every browser. */
export function Bar({ label, ratio }: { label: string; ratio: number | undefined }) {
  return (
    <span className="budget__bar" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct(ratio)} aria-valuetext={`${Math.round((ratio ?? 0) * 100)}% of the limit`}>
      <span className="budget__fill" style={{ width: `${pct(ratio)}%` }} />
    </span>
  )
}

/** Progress toward the factory's budget while (or after) a run: one meter per configured limit. */
export function BudgetMeter({ progress }: { progress: BudgetProgress }) {
  return (
    <div className={`budget budget--${progress.level}`}>
      {progress.maxCostUsd !== undefined ? (
        <div className="budget__row">
          <span className="budget__label">
            {progress.costUsd !== undefined ? `${formatUsd(progress.costUsd)} of ${formatUsd(progress.maxCostUsd)}` : `Limit ${formatUsd(progress.maxCostUsd)}`}
          </span>
          {progress.costRatio !== undefined ? (
            <Bar label="Cost against budget" ratio={progress.costRatio} />
          ) : (
            <span className="faint">cost not tracked: no pricing for the providers used</span>
          )}
        </div>
      ) : null}
      {progress.maxTokens !== undefined ? (
        <div className="budget__row">
          <span className="budget__label">{formatCount(progress.tokens)} of {formatCount(progress.maxTokens)} tokens</span>
          <Bar label="Tokens against budget" ratio={progress.tokenRatio} />
        </div>
      ) : null}
      {progress.level === 'over' ? <span className="budget__flag">Over budget</span> : progress.level === 'warn' ? <span className="budget__flag budget__flag--warn">Close to the limit</span> : null}
    </div>
  )
}
