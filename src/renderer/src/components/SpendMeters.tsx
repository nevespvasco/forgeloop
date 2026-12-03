import type { SpendLine } from '@shared/spend'
import { Bar } from '@/features/runs/BudgetMeter'
import { describeUsage, limitMeterRows } from '@/lib/spend'

/** Today's use of one scope (all providers, or one provider) against its daily limits: one meter per limit set. */
export function SpendMeters({ line, showUsage = true }: { line: SpendLine; showUsage?: boolean }) {
  const rows = limitMeterRows(line)
  return (
    <div className="spend-meters" data-spend-scope={line.providerId ?? 'all'}>
      {showUsage ? <span className="spend-meters__usage">{describeUsage(line)}</span> : null}
      {rows.length > 0 ? (
        <div className="budget">
          {rows.map((row) => (
            <div key={row.measure} className={`budget__row budget--${row.level}`}>
              <Bar label={`${line.name}: ${row.measure === 'cost' ? 'cost' : 'tokens'} today against the daily limit`} ratio={row.ratio} />
              <span className="budget__label">{row.label}</span>
              {row.level === 'over' ? <span className="budget__flag">Used up</span> : row.level === 'warn' ? <span className="budget__flag budget__flag--warn">Close to the limit</span> : null}
            </div>
          ))}
        </div>
      ) : (
        <span className="faint">No daily limit</span>
      )}
    </div>
  )
}
