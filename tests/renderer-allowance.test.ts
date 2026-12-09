import { describe, expect, it } from 'vitest'
import { allowanceRows, dockRows, dockSummary, filterDockRows, observedText, sliceWindow, tightestSummary } from '../src/renderer/src/lib/allowance'
import type { ProviderAllowance, QuotaWindow } from '../src/shared/spend'

const NOW = Date.parse('2026-12-09T10:00:00Z')
const win = (extra: Partial<QuotaWindow>): QuotaWindow => ({ kind: 'five-hour', status: 'ok', source: 'provider', ...extra })
const rows = (...windows: QuotaWindow[]) => allowanceRows({ providerId: 'p', windows }, NOW)

describe('allowance rows', () => {
  it('says how much is used and when it resets', () => {
    const [row] = rows(win({ usedFraction: 0.62, resetsAt: new Date(NOW + 108 * 60_000).toISOString() }))
    expect(row).toMatchObject({ title: '5-hour window', used: '62% used', reset: 'resets in 1h 48m', level: 'ok', source: 'reported by the provider' })
  })

  it('takes the level from the status the provider gave, then from the fraction', () => {
    expect(rows(win({ usedFraction: 0.2, status: 'blocked' }))[0]?.level).toBe('over')
    expect(rows(win({ usedFraction: 0.2, status: 'warning' }))[0]?.level).toBe('warn')
    expect(rows(win({ usedFraction: 0.85 }))[0]?.level).toBe('warn')
    expect(rows(win({}))[0]).toMatchObject({ level: 'ok', used: 'No figure yet' })
    expect(rows(win({ status: 'blocked' }))[0]?.used).toBe('Used up')
  })

  it('shows a refreshed window as reset, and an arrived reset time as now', () => {
    expect(rows(win({ usedFraction: 0, stale: true }))[0]).toMatchObject({ used: 'Not used since it reset', reset: 'reset since the last run' })
    expect(rows(win({ usedFraction: 0.5, resetsAt: new Date(NOW).toISOString() }))[0]?.reset).toBe('resetting now')
  })

  it('writes a local daily window in the units it was set in', () => {
    const [row] = rows({ kind: 'daily', source: 'local', status: 'ok', usedFraction: 0.5, used: { costUsd: 2.5, tokens: 1000 }, limit: { costUsd: 5, tokens: 2000 } })
    expect(row?.used).toBe('$2.50 of $5.00 · 1.0k of 2.0k tokens')
    expect(row?.source).toBe('counted from runs in this app')
  })

  it('tells how old a report is', () => {
    expect(observedText(undefined, NOW)).toBeUndefined()
    expect(observedText(NOW - 5_000, NOW)).toBe('updated just now')
    expect(observedText(NOW - 12 * 60_000, NOW)).toBe('updated 12m ago')
  })

  it('summarises the tightest window in one line', () => {
    const tight = win({ kind: 'weekly', usedFraction: 0.9, status: 'warning', resetsAt: new Date(NOW + 3 * 86_400_000).toISOString() })
    const allowance: ProviderAllowance = { providerId: 'p', name: 'P', windows: [win({ usedFraction: 0.1 }), tight], tightest: tight }
    expect(tightestSummary(allowance, NOW)).toEqual({ text: 'Weekly limit · 90% used · resets in 3d 0h', level: 'warn' })
    expect(tightestSummary({ providerId: 'p', name: 'P', windows: [] }, NOW)).toBeUndefined()
  })
})

describe('dock rows', () => {
  const allowance = (id: string, windows: QuotaWindow[]): ProviderAllowance => {
    const tightest = windows.reduce<QuotaWindow | undefined>((a, w) => (!a || (w.usedFraction ?? 0) > (a.usedFraction ?? 0) ? w : a), undefined)
    return { providerId: id, name: id.toUpperCase(), windows, ...(tightest ? { tightest } : {}) }
  }

  it('shows the tightest window of each provider, the closest to its limit first', () => {
    const rows = dockRows(
      [
        allowance('claude', [win({ usedFraction: 0.3, resetsAt: new Date(NOW + 60_000).toISOString() }), win({ kind: 'weekly', usedFraction: 0.5 })]),
        allowance('codex', [win({ usedFraction: 0.9, status: 'warning', resetsAt: new Date(NOW + 108 * 60_000).toISOString() })])
      ],
      new Map(),
      NOW
    )
    expect(rows.map((r) => [r.providerId, r.text, r.level])).toEqual([
      ['codex', '5h 90% · 1h 48m', 'warn'],
      ['claude', 'week 50%', 'ok']
    ])
    expect(rows[1]?.detail.split('\n')).toHaveLength(2)
  })

  it('shows what a provider that reports no limit used today, and leaves out one that used nothing', () => {
    const rows = dockRows([allowance('gemini', []), allowance('idle', [])], new Map([['gemini', 12_000]]), NOW)
    expect(rows).toEqual([expect.objectContaining({ providerId: 'gemini', text: '12k tokens today', ratio: undefined, level: 'ok' })])
  })

  it('says used up for a blocked window with no figure', () => {
    expect(dockRows([allowance('claude', [win({ status: 'blocked' })])], new Map(), NOW)[0]).toMatchObject({ text: '5h used up', level: 'over' })
  })
})

describe('a thousand providers', () => {
  const many = Array.from({ length: 1000 }, (_, i): ProviderAllowance => {
    const used = ((i * 37) % 101) / 100
    const w = win({ usedFraction: used, status: used >= 1 ? 'blocked' : used >= 0.8 ? 'warning' : 'ok' })
    return { providerId: `p${i}`, name: `Provider ${i + 1}`, windows: [w], tightest: w }
  })
  const rows = dockRows(many, new Map(), NOW)

  it('puts the closest to their limit first and counts the states in one line', () => {
    expect(rows).toHaveLength(1000)
    expect(rows[0]?.level).toBe('over')
    const levels = rows.map((r) => r.level)
    expect(levels).toEqual([...levels].sort((a, b) => ({ over: 0, warn: 1, ok: 2 })[a] - ({ over: 0, warn: 1, ok: 2 })[b]))
    const summary = dockSummary(rows)
    expect(summary.total).toBe(1000)
    expect(summary.over + summary.close + levels.filter((l) => l === 'ok').length).toBe(1000)
    expect(summary.over).toBeGreaterThan(0)
  })

  it('searches by every word of the name, and filters by state', () => {
    expect(filterDockRows(rows, 'provider 1000', 'all').map((r) => r.name)).toEqual(['Provider 1000'])
    expect(filterDockRows(rows, '  PROVIDER   99 ', 'all').every((r) => r.name.includes('99'))).toBe(true)
    expect(filterDockRows(rows, 'nothing like it', 'all')).toEqual([])
    const close = filterDockRows(rows, '', 'close')
    const over = filterDockRows(rows, '', 'over')
    expect(over.every((r) => r.level === 'over')).toBe(true)
    expect(close.every((r) => r.level !== 'ok')).toBe(true)
    expect(close.length).toBe(over.length + dockSummary(rows).close)
  })

  it('draws a handful of rows however long the list is', () => {
    const top = sliceWindow(1000, 0, 384, 48)
    expect(top).toEqual({ start: 0, end: 12, offset: 0, height: 48_000 })
    const middle = sliceWindow(1000, 24_000, 384, 48)
    expect(middle.end - middle.start).toBeLessThanOrEqual(16)
    expect(middle.offset).toBe(middle.start * 48)
    expect(middle.start).toBeLessThanOrEqual(500)
    expect(middle.end).toBeGreaterThan(500)
    const bottom = sliceWindow(1000, 48_000 - 384, 384, 48)
    expect(bottom.end).toBe(1000)
    expect(bottom.end - bottom.start).toBeLessThanOrEqual(16)
  })

  it('handles an empty list and a scroll position past the end', () => {
    expect(sliceWindow(0, 0, 384, 48)).toEqual({ start: 0, end: 0, offset: 0, height: 0 })
    const past = sliceWindow(10, 99_999, 384, 48)
    expect(past.start).toBeLessThanOrEqual(past.end)
    expect(past.end).toBe(10)
    expect(sliceWindow(10, -50, 384, 48).start).toBe(0)
  })
})
