import { describe, expect, it } from 'vitest'
import { withCurrentModelChoice } from '../src/shared/project-helpers'
import { factory, step } from './engine-helpers'

describe('withCurrentModelChoice (ADR-0074)', () => {
  it('takes how models are picked from the current factory and keeps the snapshot otherwise', () => {
    const snapshot = factory([step({ id: 'a', prompt: 'old a', model: 'old-a', tier: 'fast' }), step({ id: 'b', prompt: 'old b' })])
    snapshot.providerId = 'anthropic'
    snapshot.modelStrategy = 'by-kind'
    const current = factory([step({ id: 'a', prompt: 'new a', providerId: 'claude-cli' }), step({ id: 'b', prompt: 'new b', model: 'sonnet' })])
    current.providerId = 'claude-cli'
    current.modelStrategy = 'single'

    const merged = withCurrentModelChoice(snapshot, current)
    expect(merged).toMatchObject({ providerId: 'claude-cli', modelStrategy: 'single' })
    expect(merged.steps.map((s) => [s.id, s.prompt, s.providerId, s.model, s.tier])).toEqual([
      ['a', 'old a', 'claude-cli', undefined, undefined], // the current choice for a step replaces the old one, including clearing it
      ['b', 'old b', undefined, 'sonnet', undefined]
    ])
    expect(snapshot.providerId).toBe('anthropic') // the snapshot is not changed
  })

  it('keeps the snapshot when the factory is gone, and the choice of a step the factory no longer has', () => {
    const snapshot = factory([step({ id: 'a', prompt: 'a', model: 'kept' })])
    expect(withCurrentModelChoice(snapshot, null)).toBe(snapshot)
    expect(withCurrentModelChoice(snapshot, factory([])).steps[0]?.model).toBe('kept')
  })
})
