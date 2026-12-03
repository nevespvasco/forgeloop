import { describe, expect, it } from 'vitest'
import type { RunEstimate, SpendForecast, SpendLine } from '../src/shared/spend'
import { describeEstimate, describeUsage, forecastNotice, lineLevel, limitMeterRows } from '../src/renderer/src/lib/spend'

const line = (patch: Partial<SpendLine>): SpendLine => ({ scope: 'all', name: 'All providers', costUsd: 0, tokens: 0, unpricedTokens: 0, runs: 0, limit: {}, ...patch })
const noEstimate: RunEstimate = { sampleSize: 0, basis: 'none', all: { name: 'All providers', tokens: 0, highTokens: 0 }, providers: [] }

describe('limitMeterRows', () => {
  it('has one row per limit, with the meter level of the factory budget', () => {
    expect(limitMeterRows(line({ costUsd: 4, tokens: 1000 }))).toEqual([])
    const rows = limitMeterRows(line({ costUsd: 4, tokens: 120_000, limit: { maxCostUsd: 5, maxTokens: 100_000 } }))
    expect(rows).toEqual([
      { measure: 'cost', label: '$4.00 of $5.00', ratio: 0.8, level: 'warn' },
      { measure: 'tokens', label: '120k of 100k tokens', ratio: 1.2, level: 'over' }
    ])
    expect(lineLevel(line({ costUsd: 4, limit: { maxCostUsd: 5 } }))).toBe('warn')
  })
})

describe('describeUsage', () => {
  it('shows cost only when something was priced, and the unpriced part', () => {
    expect(describeUsage(line({}))).toBe('Nothing used today')
    expect(describeUsage(line({ tokens: 5000, unpricedTokens: 5000, runs: 2 }))).toBe('5.0k tokens today in 2 runs')
    expect(describeUsage(line({ costUsd: 0.42, tokens: 12_000, unpricedTokens: 2000, runs: 1 }))).toBe('$0.420 · 12k tokens (2.0k not priced) today in 1 run')
  })
})

describe('describeEstimate', () => {
  it('says nothing without history', () => {
    expect(describeEstimate(noEstimate)).toBeUndefined()
    expect(describeEstimate({ sampleSize: 3, basis: 'succeeded', all: { name: 'All', costUsd: 0.04, tokens: 12_300, highTokens: 20_000 }, providers: [] })).toBe(
      'A run of this factory uses about $0.040 and 12k tokens (average of the last 3 successful runs).'
    )
  })
})

describe('forecastNotice', () => {
  const forecast = (check: SpendForecast['check']): SpendForecast => ({ report: { since: 0, all: line({}), providers: [] }, estimate: noEstimate, providerIds: [], check })
  const warning = (level: 'reached' | 'will-exceed' | 'may-exceed', scope: 'all' | 'provider' = 'all') => ({ scope, name: 'X', measure: 'cost' as const, level, spent: 1, limit: 2, message: `${scope} ${level}` })

  it('is blocked, a warning or a caution, in that order of precedence', () => {
    expect(forecastNotice(forecast({ blocking: [], warnings: [] }))).toBeUndefined()
    expect(forecastNotice(forecast({ blocking: [warning('reached')], warnings: [warning('will-exceed')] }))).toMatchObject({ tone: 'blocked', lines: ['all reached'] })
    expect(forecastNotice(forecast({ blocking: [], warnings: [warning('may-exceed'), warning('will-exceed', 'provider'), warning('will-exceed')] }))).toMatchObject({
      tone: 'warning',
      lines: ['all will-exceed', 'provider will-exceed', 'all may-exceed']
    })
    expect(forecastNotice(forecast({ blocking: [], warnings: [warning('may-exceed')] }))).toMatchObject({ tone: 'caution' })
  })
})
