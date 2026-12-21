import { describe, expect, it } from 'vitest'
import { ZERO, addUsage } from '../src/core/engine/common'

describe('adding up what calls recorded', () => {
  it('adds the times and the cache writes, and keeps the first call’s first read instead of adding it', () => {
    const one = addUsage(ZERO, { inputTokens: 10, durationMs: 100, apiDurationMs: 60, cacheWrite5mTokens: 3, cacheWrite1hTokens: 4, firstCacheReadTokens: 0 })
    const two = addUsage(one, { inputTokens: 10, durationMs: 50, apiDurationMs: 20, cacheWrite5mTokens: 1, firstCacheReadTokens: 900 })
    expect(two).toMatchObject({ durationMs: 150, apiDurationMs: 80, cacheWrite5mTokens: 4, cacheWrite1hTokens: 4, firstCacheReadTokens: 0 })
  })
})
