import { describe, expect, it } from 'vitest'
import { stepLabel, summarizeRunCost, weightedUnits } from '../src/shared/run-cost'

describe('weighted units of one call', () => {
  it('prices plain input 1, cache reads 0.1, cache writes 1.25 and output 5 input-token equivalents', () => {
    // 1000 in = 200 plain + 600 read + 200 write; worked by hand: 200 + 60 + 250 + (100 × 5) = 1010
    expect(weightedUnits({ inputTokens: 1000, outputTokens: 100, cacheReadTokens: 600, cacheWriteTokens: 200 })).toBe(1010)
  })
  it('counts a call with no cache fields as plain input and output', () => {
    expect(weightedUnits({ inputTokens: 1000, outputTokens: 100 })).toBe(1500)
  })
  it('never counts more cache than there was input', () => {
    expect(weightedUnits({ inputTokens: 100, outputTokens: 0, cacheReadTokens: 500, cacheWriteTokens: 500 })).toBe(10)
  })
})

describe('step labels', () => {
  it('drops the loop round so every round of a step lands on one row', () => {
    expect(stepLabel('verify#3/fixes')).toBe('fixes')
    expect(stepLabel('verify#12/design')).toBe('design')
    expect(stepLabel('classify')).toBe('classify')
  })
})

describe('a run summarised by step', () => {
  const call = (path: string, inputTokens: number, outputTokens: number, cacheReadTokens = 0, cacheWriteTokens = 0, status = 'succeeded') => ({
    path, status, usage: { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens }
  })
  const steps = [
    call('verify#1/design', 1000, 100, 600, 200),
    call('verify#2/design', 1000, 100, 600, 200),
    call('verify#3/design', 0, 0, 0, 0, 'skipped'),
    call('verify#1/fixes', 2000, 500)
  ]
  const summary = summarizeRunCost(steps)

  it('counts only the calls that reached a model, and the skipped ones apart', () => {
    const design = summary.rows.find((r) => r.label === 'design')
    expect(design).toMatchObject({ calls: 2, skipped: 1, inputTokens: 2000, outputTokens: 200, cacheWriteTokens: 400, units: 2020 })
  })
  it('sorts the most expensive step first and shares add up to one', () => {
    expect(summary.rows.map((r) => r.label)).toEqual(['fixes', 'design'])
    expect(summary.totalUnits).toBe(2020 + 4500)
    expect(summary.rows.reduce((n, r) => n + r.share, 0)).toBeCloseTo(1, 10)
  })
  it('reports the cache write share of the whole bill, the line the review found largest', () => {
    // writes: 400 × 1.25 = 500 units of 6520
    expect(summary.cacheWriteShare).toBeCloseTo(500 / 6520, 10)
  })
  it('handles a run with nothing to count', () => {
    expect(summarizeRunCost([])).toEqual({ rows: [], totalUnits: 0, cacheWriteShare: 0, inheritedCalls: 0 })
  })
})

describe('what is not a call', () => {
  it('counts a step that failed before reaching a model as neither a call nor a skipped round', () => {
    const summary = summarizeRunCost([
      { path: 'verify#1/design', status: 'failed' },
      { path: 'verify#2/design', status: 'skipped' },
      { path: 'verify#3/design', status: 'succeeded', usage: { inputTokens: 100, outputTokens: 0 } }
    ])
    expect(summary.rows[0]).toMatchObject({ label: 'design', calls: 1, skipped: 1 })
  })
  it('merges the rounds of a loop that is itself a step', () => {
    expect(stepLabel('verify#3')).toBe('verify')
    expect(stepLabel('verify#3/fixes')).toBe('fixes')
  })
})

describe('a resumed run', () => {
  const call = (path: string, startedAt: number, inputTokens: number) => ({ path, startedAt, status: 'succeeded', usage: { inputTokens, outputTokens: 0 } })
  const steps = [call('verify#1/fixes', 100, 5000), call('verify#2/fixes', 900, 1000), call('verify#3/fixes', 950, 2000)]

  it('counts only what this attempt ran, the steps copied from the earlier one are inherited', () => {
    const summary = summarizeRunCost(steps, { attemptStartedAt: 500 })
    expect(summary.rows).toHaveLength(1)
    expect(summary.rows[0]).toMatchObject({ label: 'fixes', calls: 2, inputTokens: 3000 })
    expect(summary.inheritedCalls).toBe(1)
    expect(summary.totalUnits).toBe(3000)
  })
  it('counts every step when no attempt start is given', () => {
    expect(summarizeRunCost(steps).totalUnits).toBe(8000)
    expect(summarizeRunCost(steps).inheritedCalls).toBe(0)
  })
})

