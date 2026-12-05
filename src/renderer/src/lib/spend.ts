import { formatUsd } from '@shared/domain-helpers'
import type { LimitWarning, RunEstimate, SpendForecast, SpendLine } from '@shared/spend'
import { formatCount, pluralize } from './format'

export type MeterLevel = 'ok' | 'warn' | 'over'

export interface LimitMeterRow {
  measure: 'cost' | 'tokens'
  /** "$1.20 of $5.00" or "120k of 500k tokens". */
  label: string
  /** 0..1+ (not clamped). */
  ratio: number
  level: MeterLevel
}

/** Same thresholds as the factory budget meter: 80 % warns, 100 % is over. */
export function meterLevel(ratio: number): MeterLevel {
  return ratio >= 1 ? 'over' : ratio >= 0.8 ? 'warn' : 'ok'
}

/** One row per limit set on this line (cost and / or tokens). Empty when the line has no limit. */
export function limitMeterRows(line: Pick<SpendLine, 'costUsd' | 'tokens' | 'limit'>): LimitMeterRow[] {
  const rows: LimitMeterRow[] = []
  if (line.limit.maxCostUsd !== undefined) {
    const ratio = line.costUsd / line.limit.maxCostUsd
    rows.push({ measure: 'cost', label: `${formatUsd(line.costUsd)} of ${formatUsd(line.limit.maxCostUsd)}`, ratio, level: meterLevel(ratio) })
  }
  if (line.limit.maxTokens !== undefined) {
    const ratio = line.tokens / line.limit.maxTokens
    rows.push({ measure: 'tokens', label: `${formatCount(line.tokens)} of ${formatCount(line.limit.maxTokens)} tokens`, ratio, level: meterLevel(ratio) })
  }
  return rows
}

/** The worst level across a line's limits (`ok` without limits). */
export function lineLevel(line: Pick<SpendLine, 'costUsd' | 'tokens' | 'limit'>): MeterLevel {
  const rows = limitMeterRows(line)
  return rows.some((r) => r.level === 'over') ? 'over' : rows.some((r) => r.level === 'warn') ? 'warn' : 'ok'
}

/** "$0.42 · 120k tokens today in 3 runs", plus the unpriced part when there is one. */
export function describeUsage(line: Pick<SpendLine, 'costUsd' | 'tokens' | 'unpricedTokens' | 'runs'>): string {
  if (line.tokens === 0) return 'Nothing used today'
  const priced = line.tokens - line.unpricedTokens
  const cost = priced > 0 ? `${formatUsd(line.costUsd)} · ` : ''
  const unpriced = line.unpricedTokens > 0 && priced > 0 ? ` (${formatCount(line.unpricedTokens)} not priced)` : ''
  return `${cost}${formatCount(line.tokens)} tokens${unpriced} today in ${pluralize(line.runs, 'run')}`
}

/** "about $0.04 and 12.3k tokens per run (average of the last 5 runs)", or undefined without history. */
export function describeEstimate(estimate: RunEstimate): string | undefined {
  if (estimate.sampleSize === 0) return undefined
  const cost = estimate.all.costUsd !== undefined ? `${formatUsd(estimate.all.costUsd)} and ` : ''
  const runs = estimate.sampleSize === 1 ? 'the last run' : `the last ${estimate.sampleSize} ${estimate.basis === 'succeeded' ? 'successful runs' : 'runs'}`
  return `A run of this factory uses about ${cost}${formatCount(estimate.all.tokens)} tokens (average of ${runs}).`
}

export interface ForecastNotice {
  /** `blocked`: the run will be refused. `warning`: likely to pass a limit. `caution`: could pass one. */
  tone: 'blocked' | 'warning' | 'caution'
  title: string
  lines: string[]
}

/** What the Task tab says before a run starts; undefined when no daily limit is in the way. */
export function forecastNotice(forecast: SpendForecast): ForecastNotice | undefined {
  const { blocking, warnings } = forecast.check
  if (blocking.length > 0) return { tone: 'blocked', title: 'A daily limit is used up: this run will be refused.', lines: blocking.map((w) => w.message) }
  if (warnings.length === 0) return undefined
  const likely = warnings.filter((w) => w.level === 'will-exceed')
  return likely.length > 0
    ? { tone: 'warning', title: 'This run will likely pass a daily limit.', lines: sortWarnings(warnings).map((w) => w.message) }
    : { tone: 'caution', title: 'This run could pass a daily limit.', lines: sortWarnings(warnings).map((w) => w.message) }
}

/** `all` before providers, likely before possible. */
function sortWarnings(list: LimitWarning[]): LimitWarning[] {
  const rank = (w: LimitWarning): number => (w.level === 'will-exceed' ? 0 : 1) * 2 + (w.scope === 'all' ? 0 : 1)
  return [...list].sort((a, b) => rank(a) - rank(b))
}
