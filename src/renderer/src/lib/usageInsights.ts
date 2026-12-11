import type { RunSummary } from '@shared/domain'
import { startOfDay, type DayPoint } from './analytics'

/** `4.5k`, `1.2M`, `980`: short numbers for an axis or a tag. */
export function shortNumber(n: number): string {
  const abs = Math.abs(n)
  const fmt = (v: number, unit: string): string => `${v >= 100 ? Math.round(v) : Number(v.toFixed(1))}${unit}`
  if (abs >= 1e9) return fmt(n / 1e9, 'B')
  if (abs >= 1e6) return fmt(n / 1e6, 'M')
  if (abs >= 1e3) return fmt(n / 1e3, 'k')
  return String(Math.round(n * 100) / 100)
}

export type { MeterLevel } from './spend'

/** Where a value stands against a limit: warn from `warnAt` (80%) on, over at or past the limit. No limit is always ok. */
export function meterLevel(used: number, limit: number | undefined, warnAt = 0.8): import('./spend').MeterLevel {
  if (limit === undefined || limit <= 0) return 'ok'
  const ratio = used / limit
  return ratio >= 1 ? 'over' : ratio >= warnAt ? 'warn' : 'ok'
}

export interface Share {
  label: string
  /** Whole percent; the shares of one day add up to 100. */
  percent: number
  value: number
}

/**
 * What one day's value was made of, by factory: whole percentages that add up to 100 (largest remainder), largest first,
 * the top `limit` named and the rest folded into "Other".
 */
export function dayBreakdown(runs: readonly RunSummary[], day: number, value: (run: RunSummary) => number, limit = 3): Share[] {
  const totals = new Map<string, number>()
  for (const run of runs) {
    if (startOfDay(run.startedAt) !== day) continue
    const v = value(run)
    if (v > 0) totals.set(run.factoryName, (totals.get(run.factoryName) ?? 0) + v)
  }
  const sorted = [...totals.entries()].sort((a, b) => b[1] - a[1])
  const named = sorted.slice(0, limit)
  const rest = sorted.slice(limit).reduce((sum, [, v]) => sum + v, 0)
  const parts = [...named, ...(rest > 0 ? ([[`Other (${sorted.length - limit})`, rest]] as [string, number][]) : [])]
  const total = parts.reduce((sum, [, v]) => sum + v, 0)
  if (total === 0) return []
  const exact = parts.map(([label, v]) => ({ label, value: v, raw: (v / total) * 100 }))
  const floored = exact.map((p) => ({ ...p, percent: Math.floor(p.raw) }))
  let left = 100 - floored.reduce((sum, p) => sum + p.percent, 0)
  for (const p of [...floored].sort((a, b) => b.raw - Math.floor(b.raw) - (a.raw - Math.floor(a.raw)))) {
    if (left <= 0) break
    p.percent++
    left--
  }
  return floored.map(({ label, percent, value: v }) => ({ label, percent, value: v }))
}

export interface Forecast {
  /** Mean per day over the days looked at. */
  perDay: number
  /** Most likely total for the next `days`: the mean ± one standard deviation per day. */
  likely: [number, number]
  /** A wider band: ± two standard deviations. Never below zero. */
  possible: [number, number]
  /** Days the forecast is based on. */
  basis: number
}

/**
 * What the next `days` will likely use at the recent pace: the last `lookback` days (today excluded, it is not over),
 * as a likely and a possible range. Undefined with fewer than 3 days that used anything: too little to say.
 */
export function forecastNext(points: readonly DayPoint[], value: (p: DayPoint) => number, days = 7, lookback = 14): Forecast | undefined {
  const past = points.slice(0, -1).slice(-lookback).map(value)
  if (past.filter((v) => v > 0).length < 3) return undefined
  const mean = past.reduce((a, b) => a + b, 0) / past.length
  const sd = Math.sqrt(past.reduce((a, b) => a + (b - mean) ** 2, 0) / past.length)
  const band = (k: number): [number, number] => [Math.max(0, (mean - k * sd) * days), (mean + k * sd) * days]
  return { perDay: mean, likely: band(1), possible: band(2), basis: past.length }
}

/** Where the selection goes for a key inside the chart, or undefined when the key is not the chart's. */
export function chartKey(index: number, count: number, key: string): number | undefined {
  if (count === 0) return undefined
  switch (key) {
    case 'ArrowLeft':
      return Math.max(0, index - 1)
    case 'ArrowRight':
      return Math.min(count - 1, index + 1)
    case 'Home':
      return 0
    case 'End':
      return count - 1
    default:
      return undefined
  }
}

/** How many named colours the data palette has; the rest share the "other" colour. */
export const DATA_SLOTS = 5

/**
 * A colour slot (1…DATA_SLOTS) for each of the first labels, in the order given (largest first), and `other` for the
 * rest. The same label keeps its colour everywhere on the page: in the bars, the legend, the day panel and the table.
 */
export function colorSlots(labels: readonly string[]): Map<string, number | 'other'> {
  const slots = new Map<string, number | 'other'>()
  labels.forEach((label, i) => slots.set(label, i < DATA_SLOTS ? i + 1 : 'other'))
  return slots
}

export interface StackPart {
  key: string
  value: number
}

/**
 * Each day's value split by factory, in the order of `keys` (largest first), with everything outside `keys` as one
 * `other` part. Parts with nothing are left out.
 */
export function stackedDays(runs: readonly RunSummary[], days: readonly number[], value: (run: RunSummary) => number, keys: readonly string[]): StackPart[][] {
  const index = new Map(days.map((d, i) => [d, i]))
  const known = new Set(keys)
  const sums = days.map(() => new Map<string, number>())
  for (const run of runs) {
    const i = index.get(startOfDay(run.startedAt))
    if (i === undefined) continue
    const v = value(run)
    if (v <= 0) continue
    const key = known.has(run.factoryName) ? run.factoryName : 'other'
    const day = sums[i] as Map<string, number>
    day.set(key, (day.get(key) ?? 0) + v)
  }
  return sums.map((day) => [...keys, 'other'].flatMap((key) => (day.get(key) ? [{ key, value: day.get(key) as number }] : [])))
}

/** Points of a small trend line in a 100×24 box, highest value at the top. Flat at the bottom when everything is zero. */
export function sparkline(values: readonly number[]): string {
  if (values.length === 0) return ''
  const max = Math.max(...values, 0)
  const step = values.length > 1 ? 100 / (values.length - 1) : 0
  return values.map((v, i) => `${(i * step).toFixed(2)},${(22 - (max === 0 ? 0 : (v / max) * 20)).toFixed(2)}`).join(' ')
}
