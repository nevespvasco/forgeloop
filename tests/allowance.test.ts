import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ProviderConfigSchema } from '../src/shared/domain'
import { createQuotaService } from '../src/core/quota'
import { dailyWindow, expireWindows, formatDuration, mergeAllowance, quotaTitle, tightestWindow, timeUntil, type QuotaWindow, type SpendLine, type SpendReport } from '../src/shared/spend'
import { tempDir } from './helpers'

const NOW = Date.parse('2026-12-09T10:00:00')
const win = (extra: Partial<QuotaWindow>): QuotaWindow => ({ kind: 'five-hour', status: 'ok', source: 'provider', ...extra })
const line = (extra: Partial<SpendLine>): SpendLine => ({ scope: 'provider', providerId: 'p', name: 'P', costUsd: 0, tokens: 0, unpricedTokens: 0, runs: 0, limit: {}, ...extra })

describe('allowance windows', () => {
  it('picks the window closest to its limit, blocked first', () => {
    expect(tightestWindow([])).toBeUndefined()
    expect(tightestWindow([win({ usedFraction: 0.2 }), win({ kind: 'weekly', usedFraction: 0.7 })])?.kind).toBe('weekly')
    expect(tightestWindow([win({ usedFraction: 0.9, status: 'warning' }), win({ kind: 'weekly', status: 'blocked' })])?.kind).toBe('weekly')
    expect(tightestWindow([win({ usedFraction: 0.1 }), win({ kind: 'weekly' })])?.kind).toBe('five-hour')
  })

  it('counts down to a reset and never below zero', () => {
    expect(timeUntil(new Date(NOW + 90_000).toISOString(), NOW)).toBe(90_000)
    expect(timeUntil(new Date(NOW - 5).toISOString(), NOW)).toBe(0)
    expect(timeUntil(undefined, NOW)).toBeUndefined()
    expect(timeUntil('soon', NOW)).toBeUndefined()
  })

  it('writes durations with the two largest units', () => {
    expect([45_000, 12 * 60_000, 108 * 60_000, 3 * 86_400_000 + 3 * 3_600_000].map(formatDuration)).toEqual(['45s', '12m', '1h 48m', '3d 3h'])
    expect(quotaTitle({ kind: 'weekly-model', label: 'opus' })).toBe('Weekly limit (opus)')
  })

  it('shows a window whose reset time has passed as unused, not still full', () => {
    const [past, future, local] = expireWindows(
      [win({ usedFraction: 0.9, status: 'warning', resetsAt: new Date(NOW - 1000).toISOString() }), win({ usedFraction: 0.9, resetsAt: new Date(NOW + 1000).toISOString() }), win({ source: 'local', usedFraction: 1, resetsAt: new Date(NOW - 1000).toISOString() })],
      NOW
    ) as [QuotaWindow, QuotaWindow, QuotaWindow]
    expect(past).toMatchObject({ usedFraction: 0, status: 'ok', stale: true })
    expect(past.resetsAt).toBeUndefined()
    expect(future.usedFraction).toBe(0.9)
    expect(local.usedFraction).toBe(1) // only what a provider reported can expire; local windows are recounted
  })

  it('turns a daily limit into a window that resets at the next local midnight', () => {
    expect(dailyWindow(line({}), NOW)).toBeUndefined()
    const w = dailyWindow(line({ costUsd: 4, tokens: 90, limit: { maxCostUsd: 5, maxTokens: 100 } }), NOW)
    expect(w).toMatchObject({ kind: 'daily', usedFraction: 0.9, status: 'warning', source: 'local' })
    expect(new Date(w?.resetsAt ?? '').getTime()).toBe(new Date(2026, 11, 10).getTime())
    expect(dailyWindow(line({ tokens: 100, limit: { maxTokens: 100 } }), NOW)?.status).toBe('blocked')
  })

  it('merges what the provider said with the daily limit', () => {
    const provider = { id: 'p', name: 'P', billing: 'subscription' as const }
    const merged = mergeAllowance(provider, { windows: [win({ usedFraction: 0.4 })], observedAt: 7 }, line({ tokens: 50, limit: { maxTokens: 100 } }), NOW)
    expect(merged.windows.map((w) => w.kind)).toEqual(['five-hour', 'daily'])
    expect(merged).toMatchObject({ billing: 'subscription', observedAt: 7, tightest: { kind: 'daily' } })
    expect(mergeAllowance(provider, undefined, undefined, NOW)).toEqual({ providerId: 'p', name: 'P', billing: 'subscription', windows: [] })
  })
})

describe('the quota service', () => {
  const provider = (id: string, extra = {}) => ProviderConfigSchema.parse({ id, name: id, kind: 'cli', command: 'x', ...extra })
  const report = { since: 0, all: line({ scope: 'all' }), providers: [] } as SpendReport

  async function make(file?: string) {
    const path = file ?? join(await tempDir(), 'quota.json')
    const service = createQuotaService({ file: path, providers: async () => [provider('claude-cli', { billing: 'subscription' }), provider('plain'), provider('off', { enabled: false, billing: 'metered' })], today: async () => report, now: () => NOW })
    return { path, service }
  }

  it('keeps the last report per provider and merges it into the allowance', async () => {
    const { service } = await make()
    service.observe('claude-cli', [win({ usedFraction: 0.5 })])
    service.observe('claude-cli', [win({ usedFraction: 0.6 })])
    const all = await service.allowance()
    // A provider with no windows and no billing has nothing to show; a disabled one is not listed.
    expect(all.map((a) => a.providerId)).toEqual(['claude-cli'])
    expect(all[0]?.windows).toEqual([win({ usedFraction: 0.6 })])
    expect(all[0]?.observedAt).toBe(NOW)
  })

  it('survives a restart, and ignores a file it cannot read', async () => {
    const first = await make()
    first.service.observe('claude-cli', [win({ usedFraction: 0.3 })])
    await first.service.allowance()
    expect(JSON.parse(await readFile(first.path, 'utf8'))['claude-cli'].windows).toHaveLength(1)
    expect((await (await make(first.path)).service.allowance())[0]?.windows[0]?.usedFraction).toBe(0.3)

    await writeFile(first.path, '{"claude-cli": 5, "x": {"observedAt": "no"}} nope')
    expect((await (await make(first.path)).service.allowance())[0]?.windows).toEqual([])
  })
})
