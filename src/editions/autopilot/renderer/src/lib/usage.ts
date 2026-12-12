import type { BreakdownRow, StatDelta, TrendRange } from '@nevespvasco/dark-ui-kit'
import type { UsageHistory, UsageSeries } from '@autopilot/shared/usage'

/** Pure view logic of the Usage screen: what each kit chart gets, from the history the app computed (ADR-0093). */

export type Unit = 'usd' | 'tokens' | 'count'

export interface UsageStat {
  id: string
  label: string
  value: number
  unit: Unit
  data: number[]
  chart: 'line' | 'bars'
  delta?: StatDelta
  deltaCaption?: string
}

export interface UsageTaskLine {
  id: string
  projectId: string
  taskId: string
  title: string
  project: string
  runs: number
  tokens: number
  costUsd: number
  /** Share of the task's cost that went to fixing its checks, 0..1. */
  fixShare: number
}

export interface UsageView {
  empty: boolean
  stats: UsageStat[]
  ranges: TrendRange[]
  metrics: { label: string; value: number; unit: Unit; data: number[] }[]
  /** The projects of the "where it went" chart: the four that spent most, then the rest together. */
  projectSegments: { id: string; name: string }[]
  lastWeek: BreakdownRow[]
  topTasks: UsageTaskLine[]
}

const sum = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0)
const last = (values: readonly number[], n: number): number[] => values.slice(Math.max(0, values.length - n))
/** The `n` values before the last `n`, or nothing when the history is too short to compare. */
const before = (values: readonly number[], n: number): number[] | undefined => (values.length >= 2 * n ? values.slice(values.length - 2 * n, values.length - n) : undefined)
const cents = (n: number): number => Math.round(n * 100) / 100

/** The change from `previous` to `now` as a badge; spending more is neither good nor bad, more on fixes is bad. */
export function changeOf(now: number, previous: number, upIsBad = false): StatDelta | undefined {
  if (previous <= 0) return undefined
  const change = (now - previous) / previous
  if (Math.abs(change) < 0.005) return { label: '0%', direction: 'up', tone: 'neutral' }
  const direction = change > 0 ? 'up' : 'down'
  return { label: `${Math.round(Math.abs(change) * 100)}%`, direction, tone: upIsBad ? (direction === 'up' ? 'bad' : 'good') : 'neutral' }
}

const dayLabel = (at: number): string => new Date(at).toLocaleDateString('en', { month: 'short', day: 'numeric' })
const weekday = (at: number): string => new Date(at).toLocaleDateString('en', { weekday: 'short' })

export function usageView(h: UsageHistory): UsageView {
  const cost = h.all.costUsd
  const n = cost.length
  const week = Math.min(7, n)
  const fixesWeek = sum(last(h.fixes.costUsd, week))
  const spentWeek = sum(last(cost, week))

  const stats: UsageStat[] = [
    { id: 'today', label: 'Spent today', value: cost[n - 1] ?? 0, unit: 'usd', data: last(cost, week), chart: 'line', ...withDelta(changeOf(cost[n - 1] ?? 0, cost[n - 2] ?? 0), 'vs yesterday') },
    { id: 'week', label: 'Last 7 days', value: spentWeek, unit: 'usd', data: last(cost, week), chart: 'bars', ...withDelta(changeOf(spentWeek, sum(before(cost, week) ?? [])), 'vs the 7 days before') },
    { id: 'tokens', label: 'Tokens, last 7 days', value: sum(last(h.all.tokens, week)), unit: 'tokens', data: last(h.all.tokens, week), chart: 'bars', ...withDelta(changeOf(sum(last(h.all.tokens, week)), sum(before(h.all.tokens, week) ?? [])), 'vs the 7 days before') },
    {
      id: 'fixes',
      label: 'Fixing checks, last 7 days',
      value: fixesWeek,
      unit: 'usd',
      data: last(h.fixes.costUsd, week),
      chart: 'bars',
      ...withDelta(changeOf(fixesWeek, sum(before(h.fixes.costUsd, week) ?? []), true), spentWeek > 0 ? `${Math.round((fixesWeek / spentWeek) * 100)}% of the spend` : '')
    }
  ]

  const ranges: TrendRange[] = [7, 14, 30]
    .filter((size, i) => i === 0 || size <= n)
    .map((size) => {
      const span = Math.min(size, n)
      const days = last(h.days, span)
      const values = last(cost, span)
      const previous = before(cost, span)
      const delta = previous ? changeOf(sum(values), sum(previous)) : undefined
      return {
        id: `${size}d`,
        label: `${size}D`,
        total: `$${sum(values).toFixed(2)}`,
        ...(delta ? { delta: `${delta.direction === 'up' ? '+' : '−'}${delta.label}`, deltaTone: 'neutral' as const } : {}),
        points: days.map((d, i) => ({ label: dayLabel(d), value: cents(values[i] ?? 0), ...(previous ? { previous: cents(previous[i] ?? 0) } : {}) }))
      }
    })

  const metrics = [
    { label: 'Tokens', value: sum(h.all.tokens), unit: 'tokens' as const, data: h.all.tokens },
    { label: 'Runs', value: sum(h.all.runs), unit: 'count' as const, data: h.all.runs },
    { label: 'Fixing checks', value: sum(h.fixes.costUsd), unit: 'usd' as const, data: h.fixes.costUsd }
  ]

  const shown = h.projects.slice(0, 4)
  const rest = h.projects.slice(4)
  const projectSegments = [...shown.map((p) => ({ id: p.id, name: p.name })), ...(rest.length ? [{ id: 'other', name: `${rest.length} more` }] : [])]
  const lastWeekDays = last(h.days, week)
  const offset = n - week
  const lastWeek: BreakdownRow[] = lastWeekDays.map((d, i) => ({
    id: String(d),
    label: weekday(d),
    values: [...shown.map((p) => cents(p.costUsd[offset + i] ?? 0)), ...(rest.length ? [cents(sum(rest.map((p: UsageSeries) => p.costUsd[offset + i] ?? 0)))] : [])]
  }))

  const projectName = new Map(h.projects.map((p) => [p.id, p.name]))
  const topTasks: UsageTaskLine[] = h.topTasks.map((t) => {
    const total = sum(t.costUsd)
    return {
      id: t.id,
      projectId: t.projectId,
      taskId: t.taskId,
      title: t.title,
      project: projectName.get(t.projectId) ?? '–',
      runs: sum(t.runs),
      tokens: sum(t.tokens),
      costUsd: total,
      fixShare: total > 0 ? Math.min(1, t.fixCostUsd / total) : 0
    }
  })

  return { empty: sum(h.all.runs) === 0, stats, ranges, metrics, projectSegments, lastWeek, topTasks }
}

function withDelta(delta: StatDelta | undefined, caption: string): Pick<UsageStat, 'delta' | 'deltaCaption'> {
  return delta ? { delta, ...(caption ? { deltaCaption: caption } : {}) } : caption ? { deltaCaption: caption } : {}
}
