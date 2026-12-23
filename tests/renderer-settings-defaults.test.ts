import { describe, expect, it } from 'vitest'
import type { FactoryDefaults } from '@shared/domain'
import { hasShownDefault, resetShownDefaults } from '../src/renderer/src/features/settings/newFactoryDefaults'

const unseen = { workspace: { isolation: 'worktree' }, context: { exclude: ['docs/'] } } as unknown as FactoryDefaults

describe('defaults of new factories in Settings → Runs', () => {
  it('counts only what the page shows as set', () => {
    expect(hasShownDefault({})).toBe(false)
    expect(hasShownDefault(unseen)).toBe(false)
    expect(hasShownDefault({ ...unseen, budget: { maxCostUsd: 2 } })).toBe(true)
  })

  it('a reset clears what the page shows and keeps the stored values it does not show', () => {
    const reset = resetShownDefaults({ ...unseen, budget: { maxCostUsd: 2 }, modelPreset: 'quality' })
    expect(reset).toEqual(unseen)
    expect(hasShownDefault(reset)).toBe(false)
  })
})
