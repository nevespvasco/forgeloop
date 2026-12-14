import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRun, executeRun } from '../src/core/engine/engine'
import type { Chunk, ModelProvider } from '../src/core/providers/types'
import { DEFAULT_STEP_TIME_LIMIT_SEC, describeTimeLimit, stepTimeLimitSec } from '../src/shared/step-time-limits'
import { factory, host, step } from './engine-helpers'

afterEach(() => vi.useRealTimers())

describe('the wall-clock limit of a model call (ADR-0125)', () => {
  it('is an hour to write and a quarter of an hour to read, on a run nobody watches', () => {
    expect(DEFAULT_STEP_TIME_LIMIT_SEC.refine).toBe(3600)
    expect(DEFAULT_STEP_TIME_LIMIT_SEC.generate).toBe(3600)
    expect(DEFAULT_STEP_TIME_LIMIT_SEC.review).toBe(900)
    expect(stepTimeLimitSec('refine', undefined, true)).toBe(3600)
    expect(stepTimeLimitSec('review', undefined, true)).toBe(900)
    expect(stepTimeLimitSec('review', undefined, false)).toBeUndefined()
    expect(stepTimeLimitSec('command', undefined, true)).toBeUndefined()
    // The step's own value wins, on either kind of run.
    expect(stepTimeLimitSec('review', 120, false)).toBe(120)
    expect(stepTimeLimitSec('refine', 7200, true)).toBe(7200)
    expect(describeTimeLimit(3600)).toBe('1 h')
    expect(describeTimeLimit(900)).toBe('15 min')
    expect(describeTimeLimit(90)).toBe('90 s')
  })

  /** A provider that writes a little and then waits until the engine stops it, as an agent that never finishes does. */
  const hanging = (): ModelProvider => ({
    id: 'fake',
    name: 'Fake',
    async *generate(req): AsyncGenerator<Chunk> {
      yield { type: 'text', text: 'working…' }
      await new Promise<void>((_, reject) => req.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))))
    }
  })

  it('stops a call that never finishes and says how long it was allowed', async () => {
    vi.useFakeTimers()
    const f = factory([step({ id: 'build', kind: 'review', prompt: 'review it', maxDurationSec: 60 })])
    const { h } = host(hanging())
    const finished = executeRun({ run: createRun(f, 'task'), host: h, signal: new AbortController().signal })
    await vi.advanceTimersByTimeAsync(61_000)
    const r = await finished
    expect(r.status).toBe('failed')
    expect(r.error).toBe('Timed out: this review step ran for more than 1 min without finishing, so it was stopped.')
    expect(r.stepRuns[0]?.status).toBe('failed')
  })

  it('does not stop a call that finishes in time, and gives an attended run no limit of its own', async () => {
    vi.useFakeTimers()
    const quick: ModelProvider = {
      id: 'fake', name: 'Fake',
      async *generate(): AsyncGenerator<Chunk> {
        yield { type: 'text', text: 'done' }
        yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }
      }
    }
    const f = factory([step({ id: 'a', kind: 'review', prompt: 'x', maxDurationSec: 60 })])
    const { h } = host(quick)
    const r = await executeRun({ run: createRun(f, 'task'), host: h, signal: new AbortController().signal })
    expect(r.status).toBe('succeeded')
    // Attended and no limit set: a hanging call is stopped by nothing but the person.
    const g = factory([step({ id: 'b', kind: 'review', prompt: 'x' })])
    const abort = new AbortController()
    const waiting = executeRun({ run: createRun(g, 'task'), host: host(hanging()).h, signal: abort.signal })
    await vi.advanceTimersByTimeAsync(3 * 3_600_000)
    abort.abort()
    expect((await waiting).status).toBe('cancelled')
  })

  it('does not count the time spent waiting for a person to answer a question', async () => {
    vi.useFakeTimers()
    let release: (() => void) | undefined
    const asking: ModelProvider = {
      id: 'fake', name: 'Fake',
      async *generate(req): AsyncGenerator<Chunk> {
        const answer = await req.onElicit?.({ message: 'which one?', field: 'choice' })
        yield { type: 'text', text: `answer: ${answer}` }
        yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }
      }
    }
    const f = factory([step({ id: 'a', kind: 'review', prompt: 'x', maxDurationSec: 60 })])
    const { h } = host(asking, {
      resolveProvider: async () => ({ provider: asking, providerId: 'fake', providerName: 'Fake', asksPermission: true }),
      requestApproval: () => new Promise((resolve) => (release = () => resolve({ action: 'approve', editedOutput: 'B' })))
    })
    const finished = executeRun({ run: createRun(f, 'task'), host: h, signal: new AbortController().signal })
    // Ten minutes pass with the question open: far past the 60 seconds, and the step is still alive.
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(release).toBeDefined()
    ;(release as () => void)()
    const r = await finished
    expect(r.status).toBe('succeeded')
    expect(r.stepRuns[0]?.output).toContain('answer: B')
  })

  it('gives an unattended run the default of the kind', async () => {
    vi.useFakeTimers()
    const f = factory([step({ id: 'build', kind: 'review', prompt: 'review it' })])
    const { h } = host(hanging())
    const finished = executeRun({ run: createRun(f, 'task', { trigger: 'autopilot' }), host: h, signal: new AbortController().signal })
    await vi.advanceTimersByTimeAsync(14 * 60_000)
    await vi.advanceTimersByTimeAsync(2 * 60_000)
    const r = await finished
    expect(r.status).toBe('failed')
    expect(r.error).toContain('more than 15 min')
  })
  it('sets no default limit under a policy that only warns about cost and time, and still obeys the step\'s own', async () => {
    vi.useFakeTimers()
    const { autonomousPolicy } = await import('../src/shared/autonomy-helpers')
    const policy = { ...autonomousPolicy(), budget: { ...autonomousPolicy().budget, onExceed: 'warn' as const } }
    const abort = new AbortController()
    const f = factory([step({ id: 'build', kind: 'review', prompt: 'review it' })])
    const waiting = executeRun({ run: createRun(f, 'task', { trigger: 'autopilot', autonomy: policy }), host: host(hanging()).h, signal: abort.signal })
    await vi.advanceTimersByTimeAsync(3 * 3_600_000)
    abort.abort()
    expect((await waiting).status).toBe('cancelled')
    // A limit the step itself sets still holds.
    const own = factory([step({ id: 'build', kind: 'review', prompt: 'review it', maxDurationSec: 60 })])
    const limited = executeRun({ run: createRun(own, 'task', { trigger: 'autopilot', autonomy: policy }), host: host(hanging()).h, signal: new AbortController().signal })
    await vi.advanceTimersByTimeAsync(61_000)
    expect((await limited).status).toBe('failed')
  })
})
