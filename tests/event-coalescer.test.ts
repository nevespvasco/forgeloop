import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RunEvent } from '@shared/domain'
import { createEventCoalescer } from '@core/engine/event-coalescer'

const delta = (runId: string, path: string, text: string, seq = 1): RunEvent =>
  ({ type: 'step.delta', runId, path, text, seq, ts: 1 }) as RunEvent
const other = (runId: string, seq: number): RunEvent =>
  ({ type: 'step.finished', runId, seq, ts: 1 }) as unknown as RunEvent

describe('createEventCoalescer', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  it('merges consecutive deltas for the same run and step into one message per interval', () => {
    const sent: RunEvent[] = []
    const c = createEventCoalescer((e) => void sent.push(e), 33)
    for (const t of ['a', 'b', 'c']) c.publish(delta('r1', '0', t))
    expect(sent).toHaveLength(0)
    vi.advanceTimersByTime(33)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ type: 'step.delta', runId: 'r1', path: '0', text: 'abc' })
  })

  it('keeps different runs and steps apart', () => {
    const sent: RunEvent[] = []
    const c = createEventCoalescer((e) => void sent.push(e))
    c.publish(delta('r1', '0', 'x'))
    c.publish(delta('r1', '1', 'y'))
    c.publish(delta('r2', '0', 'z'))
    c.publish(delta('r1', '0', 'x2'))
    c.flush()
    expect(sent.map((e) => (e as { text: string }).text)).toEqual(['xx2', 'y', 'z'])
  })

  it('flushes queued deltas before any other event so order is preserved', () => {
    const sent: RunEvent[] = []
    const c = createEventCoalescer((e) => void sent.push(e))
    c.publish(delta('r1', '0', 'hello'))
    c.publish(other('r1', 5))
    c.publish(delta('r1', '0', 'late'))
    c.flush()
    expect(sent.map((e) => e.type)).toEqual(['step.delta', 'step.finished', 'step.delta'])
    expect(sent.map((e) => (e.type === 'step.delta' ? e.text : ''))).toEqual(['hello', '', 'late'])
  })

  it('forwards non-delta events immediately and sends nothing when idle', () => {
    const sent: RunEvent[] = []
    const c = createEventCoalescer((e) => void sent.push(e))
    c.publish(other('r1', 1))
    expect(sent).toHaveLength(1)
    c.flush()
    vi.advanceTimersByTime(1000)
    expect(sent).toHaveLength(1)
  })

  it('loses no text however the deltas are split', () => {
    const sent: RunEvent[] = []
    const c = createEventCoalescer((e) => void sent.push(e), 10)
    const text = 'the quick brown fox jumps over the lazy dog'
    for (const ch of text) {
      c.publish(delta('r1', '0', ch))
      vi.advanceTimersByTime(3)
    }
    c.flush()
    expect(sent.map((e) => (e as { text: string }).text).join('')).toBe(text)
    expect(sent.length).toBeLessThan(text.length)
  })
})
