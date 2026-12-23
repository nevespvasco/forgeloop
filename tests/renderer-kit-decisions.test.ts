import { describe, expect, it } from 'vitest'
import { waitedFor } from '../src/renderer/src/kit/decisions'

describe('what waits on you, in the kit', () => {
  it('says how long something has waited in the shortest unit', () => {
    const now = 10_000_000
    expect(waitedFor(now - 20_000, now)).toBe('just now')
    expect(waitedFor(now - 5 * 60_000, now)).toBe('5m')
    expect(waitedFor(now - 3 * 3_600_000, now)).toBe('3h')
    expect(waitedFor(now - 2 * 86_400_000, now)).toBe('2d')
  })
})
