import type { RunSummary } from '@shared/domain'
import { startOfDay, type DayPoint } from '../lib/analytics'

/**
 * The data colours of the app, in the order a series takes them; the last is for "Other". Real colours, not variables: the
 * kit paints chart lines through SVG attributes, which do not resolve `var()`.
 */
export const SERIES_COLORS = ['#6ea8fe', '#45c4bf', '#b39bf2', '#e585c6', '#d9b66a'] as const
export const OTHER_COLOR = '#8f8a83'

export interface LineSeries {
  id: string
  label: string
  color: string
  values: number[]
}

/** Y-axis ticks for a chart whose largest value is `max`: 0 and four steps up to a round number above it. */
export function niceYTicks(max: number, steps = 4): number[] {
  if (!(max > 0)) return [0, 1]
  const raw = max / steps
  const magnitude = 10 ** Math.floor(Math.log10(raw))
  const unit = [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((u) => u >= raw) ?? 10 * magnitude
  return Array.from({ length: steps + 1 }, (_, i) => Number((i * unit).toPrecision(12)))
}

/**
 * One line per factory (the largest `keep`, by the metric) and one for the rest, a value per day of the period. A factory
 * that did nothing in the period gets no line.
 */
export function factoryLines(runs: readonly RunSummary[], points: readonly DayPoint[], valueOf: (run: RunSummary) => number, keep = 4): LineSeries[] {
  if (points.length === 0) return []
  const first = points[0]!.day
  const index = new Map(points.map((p, i) => [p.day, i]))
  const perFactory = new Map<string, number[]>()
  for (const run of runs) {
    const i = index.get(startOfDay(run.startedAt))
    const v = valueOf(run)
    if (i === undefined || !(v > 0) || startOfDay(run.startedAt) < first) continue
    const values = perFactory.get(run.factoryName) ?? new Array<number>(points.length).fill(0)
    values[i] = (values[i] ?? 0) + v
    perFactory.set(run.factoryName, values)
  }
  const ranked = [...perFactory.entries()].sort((a, b) => sum(b[1]) - sum(a[1]))
  const named = ranked.slice(0, keep).map(([label, values], i): LineSeries => ({ id: `f:${label}`, label, color: SERIES_COLORS[i] ?? OTHER_COLOR, values }))
  const rest = ranked.slice(keep)
  if (rest.length > 0) {
    const values = new Array<number>(points.length).fill(0)
    for (const [, v] of rest) v.forEach((n, i) => (values[i] = (values[i] ?? 0) + n))
    named.push({ id: 'other', label: `Other (${rest.length})`, color: OTHER_COLOR, values })
  }
  return named
}

const sum = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0)

/** The "up" or "down" of a change, and whether that is good: more cost and time are bad, more runs and tokens are neutral. */
export function deltaOf(fraction: number | undefined, label: string, direction: 'good-up' | 'bad-up'): { label: string; direction: 'up' | 'down'; tone: 'good' | 'bad' | 'neutral' } | undefined {
  if (fraction === undefined) return undefined
  const rounded = Math.round(fraction * 100)
  if (rounded === 0) return { label, direction: 'up', tone: 'neutral' }
  const up = fraction > 0
  return { label, direction: up ? 'up' : 'down', tone: direction === 'bad-up' ? (up ? 'bad' : 'good') : 'neutral' }
}

/** `Mon 3`: the label of a day on the chart's axis. */
export function dayTick(day: number): string {
  return new Date(day).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}
