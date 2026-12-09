import type { RunSummary } from '@shared/domain'

export type Period = '7d' | '30d' | '90d'
export type GroupBy = 'factory' | 'model' | 'project'

export const PERIOD_DAYS: Record<Period, number> = { '7d': 7, '30d': 30, '90d': 90 }
const DAY_MS = 86_400_000

export interface Totals {
  runs: number
  tokens: number
  costUsd: number
  /** Runs with a price. Runs without one count in `runs` and `tokens` but not in `costUsd`. */
  pricedRuns: number
  durationMs: number
}

export const emptyTotals = (): Totals => ({ runs: 0, tokens: 0, costUsd: 0, pricedRuns: 0, durationMs: 0 })

const tokensOf = (run: RunSummary): number => (run.usage ? run.usage.inputTokens + run.usage.outputTokens : 0)
const durationOf = (run: RunSummary): number => (run.finishedAt !== undefined ? Math.max(0, run.finishedAt - run.startedAt) : 0)

function add(totals: Totals, run: RunSummary, share = 1): void {
  totals.runs += share
  totals.tokens += tokensOf(run) * share
  totals.durationMs += durationOf(run) * share
  if (run.usage?.costUsd !== undefined) {
    totals.costUsd += run.usage.costUsd * share
    totals.pricedRuns += share
  }
}

export function totalsOf(runs: readonly RunSummary[]): Totals {
  const totals = emptyTotals()
  for (const run of runs) add(totals, run)
  return totals
}

/** Local midnight of the day `ts` falls on. */
export function startOfDay(ts: number): number {
  const d = new Date(ts)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/** The runs inside the period (ending now) and inside the period before it, for the change. */
export function splitPeriods(runs: readonly RunSummary[], period: Period, now: number): { current: RunSummary[]; previous: RunSummary[]; since: number } {
  const days = PERIOD_DAYS[period]
  const since = startOfDay(now) - (days - 1) * DAY_MS
  const before = since - days * DAY_MS
  return {
    current: runs.filter((r) => r.startedAt >= since),
    previous: runs.filter((r) => r.startedAt >= before && r.startedAt < since),
    since
  }
}

export interface DayPoint extends Totals {
  /** Local midnight. */
  day: number
}

/** One point per day of the period, empty days included, so a gap shows as a gap. */
export function dailySeries(runs: readonly RunSummary[], period: Period, now: number): DayPoint[] {
  const days = PERIOD_DAYS[period]
  const first = startOfDay(now) - (days - 1) * DAY_MS
  const points: DayPoint[] = Array.from({ length: days }, (_, i) => ({ day: first + i * DAY_MS, ...emptyTotals() }))
  for (const run of runs) {
    const index = Math.floor((startOfDay(run.startedAt) - first) / DAY_MS)
    const point = points[index]
    if (point) add(point, run)
  }
  return points
}

export interface Group extends Totals {
  key: string
  label: string
}

/**
 * Totals per factory, model or project, largest cost first (tokens when nothing is priced). A run that used several
 * models is shared evenly between them: a run keeps one usage total, not one per model.
 */
export function groupRuns(runs: readonly RunSummary[], by: GroupBy, projectName: (id: string | undefined) => string): Group[] {
  const groups = new Map<string, Group>()
  const touch = (key: string, label: string): Group => {
    let g = groups.get(key)
    if (!g) groups.set(key, (g = { key, label, ...emptyTotals() }))
    return g
  }
  for (const run of runs) {
    if (by === 'factory') add(touch(run.factoryId, run.factoryName), run)
    else if (by === 'project') add(touch(run.projectId ?? '', projectName(run.projectId)), run)
    else {
      const models = run.models.length > 0 ? run.models : ['Unknown model']
      for (const m of models) add(touch(m, m), run, 1 / models.length)
    }
  }
  return [...groups.values()].sort((a, b) => b.costUsd - a.costUsd || b.tokens - a.tokens)
}

/** Top `n` groups, with the rest folded into one "Other" row. */
export function topN(groups: readonly Group[], n: number): Group[] {
  if (groups.length <= n) return [...groups]
  const rest = groups.slice(n).reduce<Group>((acc, g) => ({ ...acc, runs: acc.runs + g.runs, tokens: acc.tokens + g.tokens, costUsd: acc.costUsd + g.costUsd, pricedRuns: acc.pricedRuns + g.pricedRuns, durationMs: acc.durationMs + g.durationMs }), { key: '__other', label: `Other (${groups.length - n})`, ...emptyTotals() })
  return [...groups.slice(0, n), rest]
}

/** Change from `previous` to `current` as a fraction (0.25 is +25%); undefined when there was nothing to compare against. */
export function change(current: number, previous: number): number | undefined {
  if (previous <= 0) return undefined
  return (current - previous) / previous
}

/** `+12%`, `−5%`, `no change`, or `new` when the earlier period had none. */
export function formatChange(fraction: number | undefined, hadNow: boolean): string {
  if (fraction === undefined) return hadNow ? 'new' : '–'
  const percent = Math.round(fraction * 100)
  if (percent === 0) return 'no change'
  return `${percent > 0 ? '+' : '−'}${Math.abs(percent)}%`
}
