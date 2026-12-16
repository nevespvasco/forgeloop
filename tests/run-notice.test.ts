import { describe, expect, it } from 'vitest'
import { noticeCheck, startNoticeWatch } from '../src/core/engine/notice'
import type { RunContext } from '../src/core/engine/context'

const context = (budget: Record<string, unknown>, usage = { inputTokens: 0, outputTokens: 0 }, startedAt = 0) => {
  const events: { type: string; kind?: string; message?: string; tokens?: number }[] = []
  const c = {
    run: { usage, startedAt },
    policy: { budget: { midStream: true, onExceed: 'warn', ...budget } },
    fns: { emit: async (e: { type: string }) => void events.push(e) }
  } as unknown as RunContext
  return { c, events }
}

describe('run notices (never a stop)', () => {
  it('says so once per slice of tokens, and not again until the next slice', async () => {
    const { c, events } = context({ notifyEveryTokens: 1_000_000 }, { inputTokens: 2_300_000, outputTokens: 10_000 })
    const state = { tokens: 0, time: 0 }
    await noticeCheck(c, 60_000, state)
    expect(events.map((e) => [e.type, e.kind])).toEqual([['run.notice', 'tokens']])
    expect(events[0]?.message).toContain('2.3M new tokens')
    await noticeCheck(c, 120_000, state)
    expect(events).toHaveLength(1)
    ;(c.run.usage as { inputTokens: number }).inputTokens = 3_100_000
    await noticeCheck(c, 180_000, state)
    expect(events).toHaveLength(2)
  })

  it('counts new tokens only: what was read again from the cache is left out', async () => {
    const { c, events } = context({ notifyEveryTokens: 1_000_000 }, { inputTokens: 1_400_000, outputTokens: 20_000, cacheReadTokens: 1_250_000 } as never)
    await noticeCheck(c, 60_000, { tokens: 0, time: 0 })
    expect(events).toHaveLength(0)
    ;(c.run.usage as { inputTokens: number }).inputTokens = 2_300_000
    await noticeCheck(c, 120_000, { tokens: 0, time: 0 })
    expect(events[0]).toMatchObject({ kind: 'tokens', tokens: 1_070_000 })
    expect(events[0]?.message).toContain('1.1M new tokens')
  })

  it('says so every so many minutes of wall clock, and mentions nothing was stopped', async () => {
    const { c, events } = context({ notifyEveryMinutes: 15 })
    const state = { tokens: 0, time: 0 }
    await noticeCheck(c, 14 * 60_000, state)
    expect(events).toHaveLength(0)
    await noticeCheck(c, 16 * 60_000, state)
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ kind: 'time' })
    expect(events[0]?.message).toContain('Nothing was stopped')
    await noticeCheck(c, 31 * 60_000, state)
    expect(events).toHaveLength(2)
  })

  it('is off when the thresholds are unset or zero, and a watcher is then not even started', async () => {
    const off = context({ notifyEveryTokens: 0, notifyEveryMinutes: 0 }, { inputTokens: 9e9, outputTokens: 0 })
    await noticeCheck(off.c, 9e9, { tokens: 0, time: 0 })
    expect(off.events).toHaveLength(0)
    const none = context({})
    const watch = startNoticeWatch(none.c, 1)
    await new Promise((r) => setTimeout(r, 20))
    watch.stop()
    expect(none.events).toHaveLength(0)
  })

  it('a notice that cannot be written does not throw into the run', async () => {
    const { c } = context({ notifyEveryTokens: 1 }, { inputTokens: 5, outputTokens: 0 })
    c.fns.emit = async () => {
      throw new Error('disk full')
    }
    await expect(noticeCheck(c, 1, { tokens: 0, time: 0 })).resolves.toBeUndefined()
  })

  it('the watcher looks at the clock on its own, so a step waiting quietly still gets its notice', async () => {
    const { c, events } = context({ notifyEveryTokens: 10 }, { inputTokens: 25, outputTokens: 0 })
    const watch = startNoticeWatch(c, 5)
    await new Promise((r) => setTimeout(r, 40))
    watch.stop()
    expect(events.length).toBe(1)
  })
})
