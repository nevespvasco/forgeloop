import { describe, expect, it } from 'vitest'
import type { RunSummary } from '../src/shared/domain'
import { dailySeries } from '../src/renderer/src/lib/analytics'
import { deltaOf, factoryLines, niceYTicks } from '../src/renderer/src/kit/usage'

const DAY = 86_400_000
const NOW = new Date('2026-12-11T12:00:00').getTime()
const run = (factoryName: string, daysAgo: number, tokens: number): RunSummary =>
  ({ id: `${factoryName}${daysAgo}${tokens}`, factoryId: factoryName, factoryName, startedAt: NOW - daysAgo * DAY, usage: { inputTokens: tokens, outputTokens: 0 } }) as unknown as RunSummary
const tokens = (r: RunSummary): number => (r.usage ? r.usage.inputTokens + r.usage.outputTokens : 0)

describe('usage chart data', () => {
  it('gives round y ticks that reach above the largest value', () => {
    expect(niceYTicks(0)).toEqual([0, 1])
    const ticks = niceYTicks(87)
    expect(ticks[0]).toBe(0)
    expect(ticks.at(-1)!).toBeGreaterThanOrEqual(87)
    expect(ticks.length).toBe(5)
  })

  it('makes a line per factory by day, the largest first, and folds the rest into Other', () => {
    const runs = [run('A', 0, 100), run('A', 1, 50), run('B', 0, 10), run('C', 2, 1), run('D', 0, 1)]
    const points = dailySeries(runs, '7d', NOW)
    const lines = factoryLines(runs, points, tokens, 2)
    expect(lines.map((l) => l.label)).toEqual(['A', 'B', 'Other (2)'])
    expect(lines[0]?.values).toHaveLength(7)
    expect(lines[0]?.values.at(-1)).toBe(100)
    expect(lines[2]?.values.reduce((a, b) => a + b, 0)).toBe(2)
  })

  it('says which direction a change went and whether it is bad', () => {
    expect(deltaOf(undefined, '', 'bad-up')).toBeUndefined()
    expect(deltaOf(0.5, '50%', 'bad-up')).toEqual({ label: '50%', direction: 'up', tone: 'bad' })
    expect(deltaOf(-0.2, '20%', 'bad-up')).toEqual({ label: '20%', direction: 'down', tone: 'good' })
    expect(deltaOf(0.5, '50%', 'good-up')?.tone).toBe('neutral')
    expect(deltaOf(0.001, '0%', 'bad-up')?.tone).toBe('neutral')
  })
})
