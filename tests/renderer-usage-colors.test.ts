import { describe, expect, it } from 'vitest'
import { colorSlots, sparkline, stackedDays } from '../src/renderer/src/lib/usageInsights'
import { startOfDay } from '../src/renderer/src/lib/analytics'

const DAY = startOfDay(new Date(2026, 5, 15, 12).getTime())
const run = (factoryName: string, cost: number, day = DAY) => ({ factoryName, startedAt: day + 3_600_000, usage: { inputTokens: 0, outputTokens: 0, costUsd: cost } }) as never

describe('usage colours', () => {
  it('gives the first five labels their own colour and the rest a shared one', () => {
    const slots = colorSlots(['a', 'b', 'c', 'd', 'e', 'f'])
    expect([...slots.values()]).toEqual([1, 2, 3, 4, 5, 'other'])
  })

  it('splits each day by factory in rank order, the rest as one part', () => {
    const days = [DAY - 86_400_000, DAY]
    const stacks = stackedDays([run('A', 1), run('B', 3), run('C', 2), run('A', 5, DAY - 86_400_000)], days, (r) => (r as { usage: { costUsd: number } }).usage.costUsd, ['B', 'A'])
    expect(stacks[0]).toEqual([{ key: 'A', value: 5 }])
    expect(stacks[1]).toEqual([{ key: 'B', value: 3 }, { key: 'A', value: 1 }, { key: 'other', value: 2 }])
  })

  it('draws a trend line in a 100 by 24 box, flat when everything is zero', () => {
    expect(sparkline([0, 10])).toBe('0.00,22.00 100.00,2.00')
    expect(sparkline([0, 0])).toBe('0.00,22.00 100.00,22.00')
    expect(sparkline([])).toBe('')
  })
})
