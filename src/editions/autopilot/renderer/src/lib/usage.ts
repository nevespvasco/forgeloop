import type { TrendRange } from 'aifactory-ui'
import { formatDuration, quotaTitle, timeUntil, type QuotaWindow } from '@shared/spend'
import type { UsageHistory, UsageSeries } from '@autopilot/shared/usage'
import type { Tone } from './work'

/** Pure view logic of the Usage screen, from the history the app computed (ADR-0093). */

/** What the screen counts in: dollars, or tokens when none of the models has a price (a subscription has none). */
export type Measure = 'usd' | 'tokens'

export interface UsageLine {
  id: string
  name: string
  runs: number
  tokensIn: number
  tokensOut: number
  costUsd: number
}

export interface UsageTaskLine extends UsageLine {
  projectId: string
  taskId: string
  project: string
  /** Share of the task's cost that went to fixing its checks, 0..1. */
  fixShare: number
}

export interface UsageView {
  empty: boolean
  measure: Measure
  /** What the last days came to, in short sentences. */
  summary: string[]
  ranges: TrendRange[]
  projects: UsageLine[]
  /** The columns of the day by day table: the four projects that spent most, then the rest together. */
  dayColumns: string[]
  days: { id: string; label: string; values: number[]; total: number }[]
  topTasks: UsageTaskLine[]
}

const sum = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0)
const last = (values: readonly number[], n: number): number[] => values.slice(Math.max(0, values.length - n))
/** The `n` values before the last `n`, or nothing when the history is too short to compare. */
const before = (values: readonly number[], n: number): number[] | undefined => (values.length >= 2 * n ? values.slice(values.length - 2 * n, values.length - n) : undefined)
const cents = (n: number): number => Math.round(n * 100) / 100

export const money = (usd: number): string => `$${usd.toFixed(2)}`
export const tokenCount = (n: number): string => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(Math.round(n)))
export const amount = (measure: Measure, n: number): string => (measure === 'usd' ? money(n) : `${tokenCount(n)} tokens`)

/** The change from `previous` to `now`, as whole percent; nothing when there is nothing to compare with. */
export function changeOf(now: number, previous: number): number | undefined {
  return previous > 0 ? Math.round(((now - previous) / previous) * 100) : undefined
}
const changeWords = (percent: number | undefined, than: string): string => (percent === undefined ? '' : percent === 0 ? `, the same as ${than}` : `, ${Math.abs(percent)}% ${percent > 0 ? 'more' : 'less'} than ${than}`)

const dayLabel = (at: number): string => new Date(at).toLocaleDateString('en', { month: 'short', day: 'numeric' })
const weekday = (at: number): string => new Date(at).toLocaleDateString('en', { weekday: 'short', day: 'numeric' })

const lineOf = (s: UsageSeries): UsageLine => ({ id: s.id, name: s.name, runs: sum(s.runs), tokensIn: sum(s.inputTokens), tokensOut: sum(s.outputTokens), costUsd: sum(s.costUsd) })

export function usageView(h: UsageHistory): UsageView {
  const measure: Measure = sum(h.all.costUsd) === 0 && sum(h.all.tokens) > 0 ? 'tokens' : 'usd'
  const of = (s: UsageSeries): number[] => (measure === 'usd' ? s.costUsd : s.tokens)
  const round = (n: number): number => (measure === 'usd' ? cents(n) : Math.round(n))
  const values = of(h.all)
  const n = values.length
  const week = Math.min(7, n)
  const weekTotal = sum(last(values, week))
  const fixes = sum(last(of(h.fixes), week))

  const summary = [
    `Today ${amount(measure, values[n - 1] ?? 0)}.`,
    `Last 7 days ${amount(measure, weekTotal)}${measure === 'usd' ? ` and ${tokenCount(sum(last(h.all.tokens, week)))} tokens` : ''}${changeWords(changeOf(weekTotal, sum(before(values, week) ?? [])), 'the 7 before')}.`,
    ...(fixes > 0 && weekTotal > 0 ? [`${Math.round((fixes / weekTotal) * 100)}% of it was to fix what failed after a pull request.`] : [])
  ]

  const ranges: TrendRange[] = [7, 14, 30]
    .filter((size, i) => i === 0 || size <= n)
    .map((size) => {
      const span = Math.min(size, n)
      const shown = last(values, span)
      const previous = before(values, span)
      const change = previous ? changeOf(sum(shown), sum(previous)) : undefined
      return {
        id: `${size}d`,
        label: `${size} days`,
        total: amount(measure, sum(shown)),
        ...(change !== undefined ? { delta: `${change < 0 ? '−' : '+'}${Math.abs(change)}%`, deltaTone: 'neutral' as const } : {}),
        points: last(h.days, span).map((d, i) => ({ label: dayLabel(d), value: round(shown[i] ?? 0), ...(previous ? { previous: round(previous[i] ?? 0) } : {}) }))
      }
    })

  const top = h.projects.slice(0, 4)
  const rest = h.projects.slice(4)
  const offset = n - week
  const days = last(h.days, week).map((d, i) => {
    const row = [...top.map((p) => of(p)[offset + i] ?? 0), ...(rest.length ? [sum(rest.map((p) => of(p)[offset + i] ?? 0))] : [])]
    return { id: String(d), label: weekday(d), values: row.map(round), total: round(values[offset + i] ?? 0) }
  })

  const projectName = new Map(h.projects.map((p) => [p.id, p.name]))
  const topTasks: UsageTaskLine[] = h.topTasks.map((t) => {
    const line = lineOf(t)
    return { ...line, name: t.title, projectId: t.projectId, taskId: t.taskId, project: projectName.get(t.projectId) ?? '–', fixShare: line.costUsd > 0 ? Math.min(1, t.fixCostUsd / line.costUsd) : 0 }
  })

  return { empty: sum(h.all.runs) === 0, measure, summary, ranges, projects: h.projects.map(lineOf), dayColumns: [...top.map((p) => p.name), ...(rest.length ? [`${rest.length} more`] : [])], days, topTasks }
}

export interface WindowLine {
  title: string
  /** 0..1 for the bar; nothing when the provider did not say how much is used. */
  used: number | undefined
  text: string
  tone: Tone
}

/** One allowance window in words. A provider may say only that it is allowed or blocked: that is never shown as 0%. */
export function windowLine(w: QuotaWindow, now: number): WindowLine {
  const left = timeUntil(w.resetsAt, now)
  const resets = left !== undefined ? `, resets in ${formatDuration(left)}` : ''
  const title = quotaTitle(w)
  if (w.status === 'blocked') return { title, used: 1, text: `Limit reached${resets}`, tone: 'error' }
  if (w.stale) return { title, used: 0, text: 'Reset since it was last reported', tone: 'neutral' }
  if (w.usedFraction === undefined) return { title, used: undefined, text: `Not reported how much is used${resets}`, tone: 'neutral' }
  return { title, used: Math.min(w.usedFraction, 1), text: `${Math.round(w.usedFraction * 100)}% used${resets}`, tone: w.status === 'warning' ? 'warning' : 'neutral' }
}
