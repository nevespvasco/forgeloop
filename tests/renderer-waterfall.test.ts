import { describe, expect, it } from 'vitest'
import { axisTicks, buildWaterfall } from '../src/renderer/src/lib/waterfall'

const step = (path: string, startedAt: number | undefined, finishedAt: number | undefined, extra: object = {}) =>
  ({ path, stepId: path.split('/').pop(), title: path, kind: 'model', status: finishedAt ? 'succeeded' : 'running', output: '', startedAt, finishedAt, ...extra }) as never

describe('buildWaterfall', () => {
  it('lays steps on one axis relative to the run start', () => {
    const w = buildWaterfall({ startedAt: 1000, finishedAt: 5000, stepRuns: [step('a', 1000, 3000, { usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.2 } }), step('b', 3000, 5000)] }, 9999)
    expect(w.totalMs).toBe(4000)
    expect(w.bars.map((b) => [b.path, b.left, b.width])).toEqual([['a', 0, 50], ['b', 50, 50]])
    expect(w.bars[0]?.tokens).toBe(15)
    expect(w.bars[0]?.costUsd).toBe(0.2)
  })

  it('ends a running step at now and skips steps that never started', () => {
    const w = buildWaterfall({ startedAt: 0, stepRuns: [step('a', 0, 1000), step('b', 1000, undefined), step('c', undefined, undefined)] }, 3000)
    expect(w.bars.map((b) => b.path)).toEqual(['a', 'b'])
    expect(w.bars[1]?.durationMs).toBe(2000)
    expect(w.totalMs).toBe(3000)
  })

  it('nests loop iterations by path depth and keeps a hairline bar visible', () => {
    const w = buildWaterfall({ startedAt: 0, finishedAt: 10_000, stepRuns: [step('loop', 0, 10_000), step('loop#1/x', 0, 1)] }, 0)
    expect(w.bars.find((b) => b.path === 'loop#1/x')?.depth).toBe(1)
    expect(w.bars.find((b) => b.path === 'loop#1/x')?.width).toBeGreaterThanOrEqual(0.6)
  })

  it('draws ticks from 0 to the total', () => {
    expect(axisTicks(4000, 4).map((t) => t.ms)).toEqual([0, 1000, 2000, 3000, 4000])
  })
})
