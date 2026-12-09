import { formatUsd } from '@shared/domain-helpers'
import { formatDuration, quotaTitle, timeUntil, type ProviderAllowance, type QuotaWindow } from '@shared/spend'
import { formatCount } from './format'
import { meterLevel, type MeterLevel } from './spend'

export interface AllowanceRow {
  key: string
  title: string
  ratio: number | undefined
  level: MeterLevel
  /** "62% used", or what the provider said when it gave no figure. */
  used: string
  /** "resets in 1h 48m", "reset since", or empty when the reset time is not known. */
  reset: string
  /** Where the figure comes from. */
  source: string
}

function usedText(w: QuotaWindow): string {
  if (w.source === 'local' && w.used) {
    const parts = [
      w.limit?.costUsd !== undefined ? `${formatUsd(w.used.costUsd ?? 0)} of ${formatUsd(w.limit.costUsd)}` : undefined,
      w.limit?.tokens !== undefined ? `${formatCount(w.used.tokens ?? 0)} of ${formatCount(w.limit.tokens)} tokens` : undefined
    ].filter(Boolean)
    if (parts.length) return parts.join(' · ')
  }
  if (w.stale) return 'Not used since it reset'
  if (w.usedFraction === undefined) return w.status === 'blocked' ? 'Used up' : 'No figure yet'
  return `${Math.round(w.usedFraction * 100)}% used`
}

/** One displayable row per window. `now` is a parameter so the countdown is the same everywhere it is shown. */
export function allowanceRows(allowance: Pick<ProviderAllowance, 'providerId' | 'windows'>, now: number): AllowanceRow[] {
  return allowance.windows.map((w, i) => {
    const left = timeUntil(w.resetsAt, now)
    return {
      key: `${allowance.providerId}:${w.kind}:${w.label ?? ''}:${i}`,
      title: quotaTitle(w),
      ratio: w.usedFraction,
      level: w.status === 'blocked' ? 'over' : w.status === 'warning' ? 'warn' : w.usedFraction === undefined ? 'ok' : meterLevel(w.usedFraction),
      used: usedText(w),
      reset: w.stale ? 'reset since the last run' : left === undefined ? '' : left === 0 ? 'resetting now' : `resets in ${formatDuration(left)}`,
      source: w.source === 'provider' ? 'reported by the provider' : 'counted from runs in this app'
    }
  })
}

/** "5 min ago" style note on how old a provider's report is, so nobody mistakes it for live data. */
export function observedText(observedAt: number | undefined, now: number): string | undefined {
  if (observedAt === undefined) return undefined
  const ago = Math.max(0, now - observedAt)
  return ago < 60_000 ? 'updated just now' : `updated ${formatDuration(ago)} ago`
}

/** The one line the status bar shows for a provider: its tightest window. */
export function tightestSummary(allowance: ProviderAllowance, now: number): { text: string; level: MeterLevel } | undefined {
  if (!allowance.tightest) return undefined
  const [row] = allowanceRows({ providerId: allowance.providerId, windows: [allowance.tightest] }, now)
  return row ? { text: [row.title, row.used, row.reset].filter(Boolean).join(' · '), level: row.level } : undefined
}

export interface DockRow {
  providerId: string
  name: string
  /** The tightest window's used fraction; absent when the row only says how much was used today. */
  ratio: number | undefined
  level: MeterLevel
  /** "5h 62% · 1h 48m", or "12k tokens today". */
  text: string
  /** Every window, one per line, for the tooltip. */
  detail: string
}

const SHORT_KIND = { 'five-hour': '5h', weekly: 'week', 'weekly-model': 'week', 'per-minute': 'min', daily: 'day' } as const

const LEVEL_RANK: Record<MeterLevel, number> = { ok: 0, warn: 1, over: 2 }

/**
 * What the always-visible dock shows: one row per provider that has something to say, the closest to its limit first.
 * A provider with windows shows its tightest; one without (a CLI that reports nothing) shows what it used today, so it is
 * never silently missing. A provider with neither is left out.
 */
export function dockRows(allowances: readonly ProviderAllowance[], tokensToday: ReadonlyMap<string, number>, now: number): DockRow[] {
  const rows: DockRow[] = []
  for (const a of allowances) {
    const tight = a.tightest
    if (tight) {
      const [row] = allowanceRows({ providerId: a.providerId, windows: [tight] }, now)
      const left = timeUntil(tight.resetsAt, now)
      const percent = tight.usedFraction === undefined ? (tight.status === 'blocked' ? 'used up' : '') : `${Math.round(tight.usedFraction * 100)}%`
      const text = [SHORT_KIND[tight.kind], percent, left ? `· ${formatDuration(left)}` : ''].filter(Boolean).join(' ')
      const detail = allowanceRows(a, now).map((r) => [r.title, r.used, r.reset].filter(Boolean).join(' · ')).join('\n')
      rows.push({ providerId: a.providerId, name: a.name, ratio: tight.usedFraction, level: row?.level ?? 'ok', text, detail })
      continue
    }
    const tokens = tokensToday.get(a.providerId) ?? 0
    if (tokens > 0) rows.push({ providerId: a.providerId, name: a.name, ratio: undefined, level: 'ok', text: `${formatCount(tokens)} tokens today`, detail: 'No limit reported by this provider. Set a daily limit in its settings.' })
  }
  return rows.sort((x, y) => LEVEL_RANK[y.level] - LEVEL_RANK[x.level] || (y.ratio ?? -1) - (x.ratio ?? -1))
}

/* ------------------------------ many providers ------------------------------ */

export interface DockSummary {
  /** Providers with a row. */
  total: number
  /** At 80 % or more of a window, or told so by the provider, but not used up. */
  close: number
  /** At a window's limit. */
  over: number
}

/** One count per state, so a thousand providers still read as one line: "2 used up". */
export function dockSummary(rows: readonly DockRow[]): DockSummary {
  let close = 0
  let over = 0
  for (const row of rows) {
    if (row.level === 'over') over++
    else if (row.level === 'warn') close++
  }
  return { total: rows.length, close, over }
}

export type DockFilter = 'all' | 'close' | 'over'

/** Rows matching a name search (case-insensitive, every word) and a state filter: `close` means close or used up. */
export function filterDockRows(rows: readonly DockRow[], query: string, filter: DockFilter): DockRow[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return rows.filter((row) => {
    if (filter === 'over' && row.level !== 'over') return false
    if (filter === 'close' && row.level === 'ok') return false
    const name = row.name.toLowerCase()
    return words.every((word) => name.includes(word))
  })
}

export interface WindowSlice {
  /** First row to draw. */
  start: number
  /** One past the last row to draw. */
  end: number
  /** Pixels from the top of the list to the first drawn row. */
  offset: number
  /** Height of the whole list, drawn or not. */
  height: number
}

/**
 * Which rows of a long list of equal height to draw for a scroll position, so a thousand providers cost as much as ten.
 * `overscan` extra rows each side keep fast scrolling from showing gaps.
 */
export function sliceWindow(total: number, scrollTop: number, viewport: number, rowHeight: number, overscan = 4): WindowSlice {
  const first = Math.max(0, Math.floor(Math.max(0, scrollTop) / rowHeight) - overscan)
  const last = Math.min(total, Math.ceil((Math.max(0, scrollTop) + viewport) / rowHeight) + overscan)
  const start = Math.min(first, total)
  return { start, end: Math.max(start, last), offset: start * rowHeight, height: total * rowHeight }
}
