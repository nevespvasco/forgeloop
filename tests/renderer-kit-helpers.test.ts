import { describe, expect, it } from 'vitest'
import { formatRelativeTo } from '../src/renderer/src/lib/format'
import { meterLevel } from '../src/renderer/src/lib/spend'

const NOW = Date.UTC(2026, 0, 15, 12, 0, 0)
const MIN = 60_000

describe('formatRelativeTo', () => {
  it('reads the past like formatRelative', () => {
    expect(formatRelativeTo(NOW - 5 * MIN, NOW)).toBe('5m ago')
    expect(formatRelativeTo(NOW - 3 * 60 * MIN, NOW)).toBe('3h ago')
  })

  it('reads the future with "in"', () => {
    expect(formatRelativeTo(NOW + 20_000, NOW)).toBe('in a moment')
    expect(formatRelativeTo(NOW + 5 * MIN, NOW)).toBe('in 5m')
    expect(formatRelativeTo(NOW + 2 * 60 * MIN, NOW)).toBe('in 2h')
    expect(formatRelativeTo(NOW + 3 * 24 * 60 * MIN, NOW)).toBe('in 3d')
  })
})

describe('meterLevel', () => {
  it('warns from 80% and is over at the limit', () => {
    expect(meterLevel(0.5)).toBe('ok')
    expect(meterLevel(0.8)).toBe('warn')
    expect(meterLevel(1)).toBe('over')
    expect(meterLevel(1.4)).toBe('over')
  })
})
