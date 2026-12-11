import type { ReactNode } from 'react'
import { formatUsd } from '@shared/domain-helpers'
import { NumberTicker } from '@/components/NumberTicker'
import { formatCount } from '@/lib/format'
import type { BudgetProgress } from '@/lib/budget'
import { Meter } from '@nevespvasco/dark-ui-kit'
import { ratioMeter } from '@/kit/meter'

type Level = 'ok' | 'warn' | 'over'

/** Each limit gets its own colour: being close on tokens should not paint the cost bar amber. */
function levelOf(ratio: number | undefined): Level {
  if (ratio === undefined) return 'ok'
  return ratio > 1 ? 'over' : ratio >= 0.8 ? 'warn' : 'ok'
}

function MeterRow({ name, used, limit, ratio, label }: { name: string; used: ReactNode; limit: string; ratio: number | undefined; label: string }) {
  const level = levelOf(ratio)
  const percent = ratio === undefined ? undefined : Math.round(ratio * 100)
  return (
    <div className={`budget-meter__row budget-meter__row--${level}`}>
      <span className="budget-meter__name">{name}</span>
      <Meter label={label} {...ratioMeter(ratio)} />
      <span className="budget-meter__value">
        <span className="budget-meter__used">{used}</span>
        <span className="budget-meter__limit"> / {limit}</span>
      </span>
      <span className="budget-meter__pct">{percent === undefined ? '' : `${percent}%`}</span>
    </div>
  )
}

/** Progress toward the factory's budget while (or after) a run: one aligned row per configured limit. */
export function BudgetMeter({ progress }: { progress: BudgetProgress }) {
  return (
    <div className={`budget-meter budget-meter--${progress.level}`}>
      {progress.maxCostUsd !== undefined ? (
        progress.costRatio !== undefined && progress.costUsd !== undefined ? (
          <MeterRow name="Cost" used={<NumberTicker value={progress.costUsd} digits={4} format={formatUsd} />} limit={formatUsd(progress.maxCostUsd)} ratio={progress.costRatio} label="Cost against budget" />
        ) : (
          <div className="budget-meter__row">
            <span className="budget-meter__name">Cost</span>
            <span className="budget-meter__untracked">Not counted: the providers used have no prices (limit {formatUsd(progress.maxCostUsd)})</span>
          </div>
        )
      ) : null}
      {progress.maxTokens !== undefined ? (
        <MeterRow name="Tokens" used={<NumberTicker value={progress.tokens} format={formatCount} />} limit={formatCount(progress.maxTokens)} ratio={progress.tokenRatio} label="Tokens against budget" />
      ) : null}
      {progress.level !== 'ok' ? (
        <span className={`budget-meter__flag budget-meter__flag--${progress.level}`} role="status">
          {progress.level === 'over' ? 'Over budget' : 'Close to the limit'}
        </span>
      ) : null}
    </div>
  )
}
