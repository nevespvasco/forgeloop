import { describe, expect, it } from 'vitest'
import { costOf } from '../src/shared/domain-helpers'
import { PriceSchema, type Run } from '../src/shared/domain'
import { executeRun, type EngineHost } from '../src/core/engine/engine'
import type { Chunk, ModelProvider } from '../src/core/providers/types'
import { factory, host, run, step } from './engine-helpers'

// Cache accounting (token-cost review, guardrails G2 and G8): the cache fields are optional parts of `inputTokens`.

const PRICE = { inputPerMTok: 10, outputPerMTok: 50 }

describe('costOf with cache tokens', () => {
  it('is exactly the old formula when no cache tokens are reported', () => {
    expect(costOf({ inputTokens: 1_000_000, outputTokens: 1_000_000 }, PRICE)).toBe(60)
    expect(costOf({ inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, PRICE)).toBe(10)
  })

  it('prices cache reads at their own rate and the rest at the input rate', () => {
    const price = { ...PRICE, cacheReadPerMTok: 1 }
    // 800k cached + 200k plain input: 0.8 + 2 = 2.8
    expect(costOf({ inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 800_000 }, price)).toBeCloseTo(2.8)
  })

  it('never reports less than the input price when no cache price is set, and writes cost 1.25x', () => {
    expect(costOf({ inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 1_000_000 }, PRICE)).toBeCloseTo(10)
    expect(costOf({ inputTokens: 1_000_000, outputTokens: 0, cacheWriteTokens: 1_000_000 }, PRICE)).toBeCloseTo(12.5)
  })

  it('cannot go negative when a provider reports more cached tokens than input', () => {
    const cost = costOf({ inputTokens: 100, outputTokens: 0, cacheReadTokens: 900, cacheWriteTokens: 900 }, { ...PRICE, cacheReadPerMTok: 1 })
    expect(cost).toBeGreaterThanOrEqual(0)
    expect(cost).toBeCloseTo((100 * 1) / 1_000_000)
  })

  it('accepts old stored prices and rejects negative cache prices', () => {
    expect(PriceSchema.parse(PRICE)).toEqual(PRICE)
    expect(PriceSchema.safeParse({ ...PRICE, cacheReadPerMTok: -1 }).success).toBe(false)
  })
})

function reporting(usages: Partial<Parameters<typeof Object>[0]>[]): ModelProvider {
  let call = 0
  return {
    id: 'fake', name: 'Fake',
    async *generate(): AsyncGenerator<Chunk> {
      yield { type: 'text', text: 'x' }
      yield { type: 'usage', usage: usages[call++] as never }
    }
  }
}

const go = (r: Run, h: EngineHost) => executeRun({ run: r, host: h, signal: new AbortController().signal, retryDelayMs: 1 })
const priced = (h: EngineHost, pricing: Record<string, unknown>): EngineHost => ({
  ...h,
  resolveProvider: async (sel, f) => ({ ...(await h.resolveProvider(sel, f)), pricing: pricing as never })
})

describe('the engine carries cache tokens into step and run usage', () => {
  it('sums them, keeps inputTokens as the whole input and prices them', async () => {
    const provider = reporting([
      { inputTokens: 1_000_000, outputTokens: 0, cacheWriteTokens: 1_000_000 },
      { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 1_000_000 }
    ])
    const { h } = host(provider)
    const r = run(factory([step({ id: 'a', prompt: 'a' }), step({ id: 'b', prompt: 'b' })]))
    await go(r, priced(h, { '*': { ...PRICE, cacheReadPerMTok: 1 } }))
    expect(r.usage).toMatchObject({ inputTokens: 2_000_000, cacheReadTokens: 1_000_000, cacheWriteTokens: 1_000_000 })
    expect(r.usage.costUsd).toBeCloseTo(12.5 + 1)
    expect(r.stepRuns[0]?.usage).toMatchObject({ cacheWriteTokens: 1_000_000 })
    expect(r.stepRuns[0]?.usage?.cacheReadTokens).toBeUndefined()
  })

  it('leaves usage without cache fields exactly as before when none are reported', async () => {
    const provider = reporting([{ inputTokens: 10, outputTokens: 5 }])
    const { h } = host(provider)
    const r = run(factory([step({ id: 'a', prompt: 'a' })]))
    await go(r, h)
    expect(r.usage).toEqual({ inputTokens: 10, outputTokens: 5 })
  })

  it('a provider cost still beats the price table', async () => {
    const provider = reporting([{ inputTokens: 100, outputTokens: 0, cacheReadTokens: 50, costUsd: 0.42 }])
    const { h } = host(provider)
    const r = run(factory([step({ id: 'a', prompt: 'a' })]))
    await go(r, priced(h, { '*': PRICE }))
    expect(r.usage.costUsd).toBeCloseTo(0.42)
  })
})
