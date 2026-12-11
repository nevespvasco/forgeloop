import { NumberTicker } from '@/components/NumberTicker'
import { change, formatChange } from '@/lib/analytics'
import { sparkline } from '@/lib/usageInsights'
import type { Metric } from './UsageCharts'

interface Props {
  label: string
  value: number
  /** The same figure for the period before, to show how it changed. */
  previous: number
  /** Counts the number up when it changes; leave out for a figure that is not a plain count or sum. */
  metric?: Metric
  format: (n: number) => string
  /** One value per day, for the line under the figure. */
  trend: readonly number[]
  /** Which data colour the trend line takes (1 to 5). */
  slot: number
}

/** A figure with how it changed since the period before and the shape of the period under it: the one KPI tile of the usage page. */
export function StatTile({ label, value, previous, metric, format, trend, slot }: Props) {
  const delta = change(value, previous)
  const direction = delta === undefined || Math.round(delta * 100) === 0 ? 'flat' : delta > 0 ? 'up' : 'down'
  return (
    <div className="usage-tile" data-slot={slot}>
      <dt>{label}</dt>
      <dd>
        <span className="usage-tile__value">{metric ? <NumberTicker value={value} digits={metric === 'cost' ? 4 : 0} format={format} /> : format(value)}</span>
        <span className={`usage-tile__delta usage-tile__delta--${direction}`} title="Compared with the period before">
          {direction === 'up' ? '↑ ' : direction === 'down' ? '↓ ' : ''}
          {formatChange(delta, value > 0)}
        </span>
      </dd>
      <svg className="usage-tile__spark" viewBox="0 0 100 24" preserveAspectRatio="none" aria-hidden="true">
        <polyline points={`0,24 ${sparkline(trend)} 100,24`} className="usage-tile__area" />
        <polyline points={sparkline(trend)} className="usage-tile__line" />
      </svg>
    </div>
  )
}
