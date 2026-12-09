import { describe, expect, it } from 'vitest'
import { chartKey, dayBreakdown, forecastNext, meterLevel, shortNumber } from '../src/renderer/src/lib/usageInsights'
import { startOfDay } from '../src/renderer/src/lib/analytics'

const DAY = startOfDay(new Date(2026, 5, 15, 12).getTime())
const run = (factoryName: string, cost: number, startedAt = DAY + 3_600_000) => ({ factoryName, startedAt, usage: { inputTokens: 0, outputTokens: 0, costUsd: cost } }) as never

describe('usage insights', () => {
  it('shortens numbers', () => {
    expect(shortNumber(980)).toBe('980')
    expect(shortNumber(4500)).toBe('4.5k')
    expect(shortNumber(1_234_000)).toBe('1.2M')
    expect(shortNumber(250_000)).toBe('250k')
    expect(shortNumber(0.125)).toBe('0.13')
  })

  it('rates a value against a limit', () => {
    expect(meterLevel(50, undefined)).toBe('ok')
    expect(meterLevel(79, 100)).toBe('ok')
    expect(meterLevel(80, 100)).toBe('warn')
    expect(meterLevel(100, 100)).toBe('over')
  })

  it('splits a day into whole percentages that add to 100, folding the tail', () => {
    const runs = [run('A', 1), run('B', 1), run('C', 1), run('D', 0.5), run('E', 0.5), run('A', 0, DAY - 86_400_000)]
    const shares = dayBreakdown(runs, DAY, (r) => r.usage.costUsd ?? 0, 3)
    expect(shares.map((s) => s.label)).toEqual(['A', 'B', 'C', 'Other (2)'])
    expect(shares.reduce((a, s) => a + s.percent, 0)).toBe(100)
    expect(dayBreakdown([], DAY, () => 1)).toEqual([])
  })

  it('forecasts a range from the recent pace, and says nothing with too little history', () => {
    const points = [1, 1, 1, 1, 9].map((v, i) => ({ day: i, runs: 0, tokens: v, costUsd: 0, pricedRuns: 0, durationMs: 0 }))
    const f = forecastNext(points, (p) => p.tokens, 7)
    expect(f?.perDay).toBe(1)
    expect(f?.likely).toEqual([7, 7])
    expect(forecastNext(points.map((p, i) => ({ ...p, tokens: i === 0 ? 1 : 0 })), (p) => p.tokens)).toBeUndefined()
    const wobbly = [0, 2, 0, 2, 5].map((v, i) => ({ day: i, runs: 0, tokens: v, costUsd: 0, pricedRuns: 0, durationMs: 0 }))
    expect(forecastNext(wobbly, (p) => p.tokens, 7)).toBeUndefined()
    const varied = [1, 3, 1, 3, 0].map((v, i) => ({ day: i, runs: 0, tokens: v, costUsd: 0, pricedRuns: 0, durationMs: 0 }))
    const g = forecastNext(varied, (p) => p.tokens, 7)
    expect(g?.likely).toEqual([7, 21])
    expect(g?.possible[0]).toBe(0)
  })

  it('walks the chart with arrows, Home and End', () => {
    expect(chartKey(3, 7, 'ArrowLeft')).toBe(2)
    expect(chartKey(6, 7, 'ArrowRight')).toBe(6)
    expect(chartKey(3, 7, 'Home')).toBe(0)
    expect(chartKey(3, 7, 'End')).toBe(6)
    expect(chartKey(3, 7, 'x')).toBeUndefined()
  })
})
