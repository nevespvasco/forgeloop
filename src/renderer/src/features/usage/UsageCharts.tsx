import { useId, useMemo, useState, type KeyboardEvent } from 'react'
import type { RunSummary } from '@shared/domain'
import type { SpendReport } from '@shared/spend'
import { formatUsd } from '@shared/domain-helpers'
import { Button } from '@/components/Button'
import { Card, CardHeader } from '@/components/Card'
import { MetaRow } from '@/components/MetaRow'
import { Meter } from '@/components/Meter'
import { NumberTicker } from '@/components/NumberTicker'
import { SkeletonBlock } from '@/components/Skeleton'
import { StatusLabel } from '@/components/StatusLabel'
import type { DayPoint } from '@/lib/analytics'
import { formatCount, pluralize } from '@/lib/format'
import { navigate } from '@/lib/router'
import { chartKey, dayBreakdown, forecastNext, meterLevel, shortNumber, stackedDays, type MeterLevel, type StackPart } from '@/lib/usageInsights'

export type Metric = 'cost' | 'tokens' | 'runs'

export const METRIC_LABEL: Record<Metric, string> = { cost: 'Cost', tokens: 'Tokens', runs: 'Runs' }
export const valueOfPoint = (p: DayPoint, metric: Metric): number => (metric === 'cost' ? p.costUsd : metric === 'tokens' ? p.tokens : p.runs)
export const formatMetric = (n: number, metric: Metric): string => (metric === 'cost' ? formatUsd(n) : formatCount(Math.round(n)))
const valueOfRun = (run: RunSummary, metric: Metric): number =>
  metric === 'cost' ? (run.usage?.costUsd ?? 0) : metric === 'tokens' ? (run.usage ? run.usage.inputTokens + run.usage.outputTokens : 0) : 1
const DAY_STYLE = { long: { weekday: 'short', month: 'short', day: 'numeric' }, short: { month: 'short', day: 'numeric' } } as const satisfies Record<string, Intl.DateTimeFormatOptions>

/** The one way this page writes a day: `long` for a selected day, `short` for the ends of the axis. */
export const formatDay = (day: number, style: keyof typeof DAY_STYLE = 'long'): string => new Date(day).toLocaleDateString(undefined, DAY_STYLE[style])

const LEVEL_TEXT: Record<MeterLevel, string> = { ok: '', warn: 'Close to the daily limit', over: 'Daily limit reached' }

/** One bar: what today used against its limit, or against nothing (a striped track) when there is none. */
function TodayMeter({ label, used, limit, format }: { label: string; used: number; limit: number | undefined; format: (n: number) => string }) {
  const level = meterLevel(used, limit)
  const text = limit ? `${format(used)} of ${format(limit)}` : `${format(used)}, no daily limit`
  return (
    <div className="usage-meter">
      <div className="usage-meter__head">
        <span className="usage-meter__label">{label}</span>
        <span className="usage-meter__value">
          <NumberTicker value={used} digits={label === 'Cost' ? 4 : 0} format={format} />
          <span className="faint"> {limit ? `of ${format(limit)}` : 'of no limit'}</span>
        </span>
      </div>
      <Meter
        label={`${label} today`}
        ratio={limit ? used / limit : undefined}
        level={limit ? level : 'neutral'}
        valueText={`${text}${LEVEL_TEXT[level] ? `. ${LEVEL_TEXT[level]}` : ''}`}
        className={limit ? undefined : 'usage-meter__open'}
      />
      {LEVEL_TEXT[level] ? <StatusLabel tone={level === 'over' ? 'error' : 'warning'} icon="alert">{LEVEL_TEXT[level]}</StatusLabel> : null}
    </div>
  )
}

/** Today against the daily limits (all providers together). The one action is where to set the limits. */
export function TodayMeters({ report }: { report: SpendReport | undefined }) {
  if (!report) return <SkeletonBlock rows={3} label="Loading today’s spending" />
  const { all } = report
  const hasLimit = all.limit.maxCostUsd !== undefined || all.limit.maxTokens !== undefined
  const level = [meterLevel(all.costUsd, all.limit.maxCostUsd), meterLevel(all.tokens, all.limit.maxTokens)].includes('over') ? 'over' : 'ok'
  return (
    <Card aria-labelledby="usage-today-title">
      <CardHeader
        id="usage-today-title"
        title="Today"
        actions={
          <Button size="sm" variant={level === 'over' ? 'primary' : 'ghost'} onClick={() => navigate({ page: 'settings', section: 'providers' })}>
            {hasLimit ? 'Change daily limits' : 'Set daily limits'}
          </Button>
        }
      />
      <MetaRow tone="muted" items={[`${pluralize(all.runs, 'run')} since midnight`]} />
      <div className="usage-today__meters">
        <TodayMeter label="Cost" used={all.costUsd} limit={all.limit.maxCostUsd} format={formatUsd} />
        <TodayMeter label="Tokens" used={all.tokens} limit={all.limit.maxTokens} format={(n) => formatCount(Math.round(n))} />
      </div>
      {all.unpricedTokens > 0 ? <MetaRow tone="muted" items={[`${formatCount(all.unpricedTokens)} tokens today had no price, so cost is a lower bound.`]} /> : null}
    </Card>
  )
}

/**
 * Bars per day. One tab stop: arrows walk the days, Home and End jump, Escape clears. The selected day shows its value and
 * what it was made of, by factory. A daily limit, when one is set for this metric, is a dashed line; the part of a bar above
 * it turns to the error colour, and the tag says so in words.
 */
export function DailyChart({ points, metric, runs, limit, keys, slots }: { points: readonly DayPoint[]; metric: Metric; runs: readonly RunSummary[]; limit?: number; keys: readonly string[]; slots: ReadonlyMap<string, number | 'other'> }) {
  const [active, setActive] = useState<number | undefined>(undefined)
  const stacks = useMemo(() => stackedDays(runs, points.map((p) => p.day), (r) => valueOfRun(r, metric), keys), [runs, points, metric, keys])
  const tagId = useId()
  const values = points.map((p) => valueOfPoint(p, metric))
  const peak = Math.max(...values, limit ?? 0, 0)
  const top = peak === 0 ? 1 : peak * 1.08
  const width = 100 / Math.max(1, points.length)
  const shown = active ?? points.length - 1
  const point = points[shown]
  const value = values[shown] ?? 0
  const shares = useMemo(() => (point ? dayBreakdown(runs, point.day, (r) => valueOfRun(r, metric)) : []), [runs, point, metric])
  const empty = values.every((v) => v === 0)

  const onKeyDown = (e: KeyboardEvent<SVGSVGElement>): void => {
    if (e.key === 'Escape') {
      setActive(undefined)
      return
    }
    const next = chartKey(shown, points.length, e.key)
    if (next === undefined) return
    e.preventDefault()
    setActive(next)
  }

  const y = (v: number): number => 40 - (v / top) * 40
  const over = limit !== undefined && value > limit
  return (
    <figure className="usage-chart">
      <div className="usage-chart__plot">
        <span className="usage-chart__axis-label usage-chart__axis-label--top" aria-hidden="true">{metric === 'cost' ? `$${shortNumber(top)}` : shortNumber(top)}</span>
        <svg
          viewBox="0 0 100 40"
          preserveAspectRatio="none"
          role="group"
          tabIndex={0}
          aria-roledescription="bar chart"
          aria-label={`${METRIC_LABEL[metric]} per day, ${points.length} days. Use the arrow keys to read each day.`}
          aria-describedby={tagId}
          onKeyDown={onKeyDown}
          onMouseLeave={() => setActive(undefined)}
        >
          <line x1="0" x2="100" y1="20" y2="20" className="usage-chart__grid" />
          {points.map((p, i) => {
            const v = values[i] ?? 0
            const isToday = i === points.length - 1
            // One segment per factory, largest at the bottom, each in that factory's colour. A day the runs cannot be split
            // for (no run summaries in range) is one plain bar.
            const parts = stacks[i]?.length ? (stacks[i] as StackPart[]) : v > 0 ? [{ key: 'other', value: v }] : []
            const scale = v > 0 ? v / parts.reduce((sum, s) => sum + s.value, 0) : 0
            let base = 40
            return (
              <g key={p.day} className={`usage-chart__day${i === shown && active !== undefined ? ' is-active' : ''}${isToday ? ' is-today' : ''}`} onMouseEnter={() => setActive(i)}>
                <rect x={i * width} y="0" width={width} height="40" className="usage-chart__hit" />
                {parts.map((part) => {
                  const h = Math.max(0.6, ((part.value * scale) / top) * 40)
                  base -= h
                  return <rect key={part.key} x={i * width + width * 0.14} y={base} width={width * 0.72} height={h} className="usage-chart__bar" data-slot={slots.get(part.key) ?? 'other'} />
                })}
                {limit !== undefined && v > limit ? <rect x={i * width + width * 0.08} y={y(v) - 0.5} width={width * 0.84} height="1" className="usage-chart__cap" /> : null}
              </g>
            )
          })}
          {limit !== undefined ? <line x1="0" x2="100" y1={y(limit)} y2={y(limit)} className="usage-chart__limit" /> : null}
        </svg>
        {limit !== undefined ? (
          <span className="usage-chart__limit-label" style={{ top: `${(y(limit) / 40) * 100}%` }} aria-hidden="true">
            daily limit {formatMetric(limit, metric)}
          </span>
        ) : null}
        {empty ? <p className="usage-chart__empty faint">No usage in this period yet.</p> : null}
      </div>
      <figcaption className="usage-chart__axis faint" aria-hidden="true">
        <span>{points[0] ? formatDay(points[0].day, 'short') : ''}</span>
        <span>today</span>
      </figcaption>
      {/* Which colour is which factory: the same colours as the bars, the day panel and the table below. */}
      {keys.length > 0 ? (
        <ul className="usage-legend" aria-label="Colours by factory">
          {keys.slice(0, 5).map((key) => (
            <li key={key}>
              <span className="usage-dot" data-slot={slots.get(key) ?? 'other'} aria-hidden="true" />
              <span className="truncate">{key}</span>
            </li>
          ))}
          {keys.length > 5 ? (
            <li>
              <span className="usage-dot" data-slot="other" aria-hidden="true" />
              <span>Other</span>
            </li>
          ) : null}
        </ul>
      ) : null}
      <div id={tagId} className={`usage-tag${over ? ' usage-tag--over' : ''}`} role="status" aria-live="polite">
        {point ? (
          <>
            <span className="usage-tag__day">{active === undefined ? 'Today' : formatDay(point.day)}</span>
            <strong className="usage-tag__value">{formatMetric(value, metric)}</strong>
            {over ? <span className="usage-tag__over">over the daily limit by {formatMetric(value - (limit ?? 0), metric)}</span> : null}
            {shares.length > 0 ? (
              <ul className="usage-tag__shares" aria-label="By factory">
                {shares.map((s) => (
                  <li key={s.label} data-slot={slots.get(s.label) ?? 'other'}>
                    <span className="usage-tag__share">
                      <span className="usage-dot" aria-hidden="true" />
                      <span className="truncate">{s.label}</span>
                      <span className="faint">{s.percent}%</span>
                    </span>
                    <span aria-hidden="true"><Meter label={`${s.label} share`} ratio={s.percent / 100} level="neutral" size="sm" valueText={`${s.percent}%`} /></span>
                  </li>
                ))}
              </ul>
            ) : (
              <span className="faint">Nothing ran.</span>
            )}
          </>
        ) : null}
      </div>
    </figure>
  )
}

/** The next seven days at the recent pace, as a likely and a possible range. Silent with too little history. */
export function ForecastTile({ points, metric }: { points: readonly DayPoint[]; metric: Metric }) {
  const f = forecastNext(points, (p) => valueOfPoint(p, metric))
  if (!f) return null
  const fmt = (n: number): string => formatMetric(n, metric)
  const max = f.possible[1] || 1
  const pct = (n: number): string => `${(n / max) * 100}%`
  return (
    <section className="usage-forecast" aria-label="Forecast">
      <div className="usage-forecast__text">
        <span className="usage-forecast__title">Next 7 days at this pace</span>
        <strong>
          {fmt(f.likely[0])}–{fmt(f.likely[1])}
        </strong>
        <span className="faint">likely · possibly up to {fmt(f.possible[1])} · about {fmt(f.perDay)} a day over the last {f.basis} days</span>
      </div>
      <span className="usage-forecast__fan" aria-hidden="true">
        <span className="usage-forecast__possible" style={{ left: pct(f.possible[0]), width: `calc(${pct(f.possible[1])} - ${pct(f.possible[0])})` }} />
        <span className="usage-forecast__likely" style={{ left: pct(f.likely[0]), width: `calc(${pct(f.likely[1])} - ${pct(f.likely[0])})` }} />
      </span>
    </section>
  )
}
