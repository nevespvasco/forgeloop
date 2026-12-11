import { useMemo, useState } from 'react'
import type { Run } from '@shared/domain'
import { CostLabel } from '@/components/CostLabel'
import { Disclosure } from '@/components/Disclosure'
import { Segmented } from '@/components/Fields'
import { Duration } from '@/components/RelativeTime'
import { EmptyValue } from '@/components/Bits'
import { useNow } from '@/lib/clock'
import { formatCount, formatDuration } from '@/lib/format'
import { STEP_STATUS_LABEL } from '@/lib/runs'
import { axisTicks, buildWaterfall } from '@/lib/waterfall'
import { formatUsd } from '@shared/domain-helpers'

type Metric = 'time' | 'cost'

/** The shortest a cost bar is drawn (percent of the track), so a step that cost almost nothing is still visible. */
const MIN_COST_BAR_PERCENT = 0.6

/**
 * The run on one time axis. A bar is a step; click it to jump to its output. The same bars can be read by cost instead
 * of time, to see which step the money went to. Status is the bar's colour and also spelled out in its label.
 */
export function WaterfallPanel({ run, active, onSelect }: { run: Run; active: boolean; onSelect(path: string): void }) {
  const [open, setOpen] = useState(false)
  const [metric, setMetric] = useState<Metric>('time')
  // The clock only ticks while the panel is open on a run that is still going.
  const tick = useNow()
  const now = open && active ? tick : (run.finishedAt ?? run.startedAt)
  const { bars, totalMs } = useMemo(() => buildWaterfall(run, now), [run, now])
  const maxCost = Math.max(0, ...bars.map((b) => b.costUsd ?? 0))
  if (bars.length < 2) return null

  return (
    <section className="waterfall" aria-label="Run timeline">
      <Disclosure label="Timeline" open={open} onToggle={setOpen}>
        <div className="waterfall__body">
          <Segmented<Metric>
            size="sm"
            label="Bars show"
            value={metric}
            options={maxCost > 0 ? [{ value: 'time', label: 'Time' }, { value: 'cost', label: 'Cost' }] : [{ value: 'time', label: 'Time' }]}
            onChange={setMetric}
          />
          <ol className="waterfall__rows">
            {bars.map((bar) => {
              const share = metric === 'cost' && maxCost > 0 ? ((bar.costUsd ?? 0) / maxCost) * 100 : undefined
              const detail = [formatDuration(bar.durationMs), bar.tokens > 0 ? `${formatCount(bar.tokens)} tokens` : '', bar.costUsd !== undefined ? formatUsd(bar.costUsd) : ''].filter(Boolean).join(' · ')
              return (
                <li key={bar.path} className="waterfall__row" style={{ ['--depth' as string]: bar.depth }}>
                  <button type="button" className="waterfall__label truncate" title={`${bar.title}: ${detail}`} onClick={() => onSelect(bar.path)}>
                    {bar.title}
                  </button>
                  <span className="waterfall__track">
                    <span
                      className={`waterfall__bar waterfall__bar--${bar.status}`}
                      role="img"
                      aria-label={`${bar.title}, ${STEP_STATUS_LABEL[bar.status]}, ${detail}`}
                      style={share === undefined ? { left: `${bar.left}%`, width: `${bar.width}%` } : { left: 0, width: `${Math.max(MIN_COST_BAR_PERCENT, share)}%` }}
                    />
                  </span>
                  <span className="waterfall__detail faint">{metric === 'cost' ? (bar.costUsd !== undefined ? <CostLabel usage={{ costUsd: bar.costUsd }} focusable={false} /> : <EmptyValue />) : <Duration ms={bar.durationMs} />}</span>
                </li>
              )
            })}
          </ol>
          {metric === 'time' ? (
            <div className="waterfall__axis" aria-hidden="true">
              {axisTicks(totalMs).map((t) => (
                <span key={t.left} style={{ left: `${t.left}%` }}>{formatDuration(t.ms)}</span>
              ))}
            </div>
          ) : null}
        </div>
      </Disclosure>
    </section>
  )
}
