import { describe, expect, it } from 'vitest'
import type { Factory, ProviderView, Step } from '../src/shared/domain'
import { modelLevels } from '../src/shared/domain-helpers'
import { deleteImpactLines, providerAvailability, providerBlockers, providerUsage, unavailableTierRows } from '../src/shared/provider-usage'
import { describeBlocker, readiness, runBlockers } from '../src/renderer/src/lib/factoryFlow'

const provider = (id: string, extra: Partial<ProviderView> = {}): ProviderView =>
  ({ id, name: id.toUpperCase(), kind: 'openai-compatible', enabled: true, defaultModel: 'm', models: [], hasSecret: true, requiresKey: true, ...extra }) as ProviderView
const plan: Step = { id: 'p', kind: 'plan', title: 'Plan', prompt: 'p', gate: 'none' } as Step
const code: Step = { id: 'c', kind: 'generate', title: 'Code', prompt: 'c', gate: 'none' } as Step
type Shape = Pick<Factory, 'steps' | 'providerId' | 'model' | 'modelStrategy'> & Partial<Pick<Factory, 'tierModels' | 'modelPreset'>>
const factory = (extra: Partial<Shape> = {}): Shape => ({ steps: [plan], providerId: undefined, model: undefined, modelStrategy: undefined, ...extra })

describe('providerAvailability', () => {
  it('tells a deleted provider, one taken off the list and one switched off apart', () => {
    const providers = [provider('on'), provider('off', { enabled: false }), provider('shipped', { added: false, enabled: false } as Partial<ProviderView>), provider('turnedOn', { added: false } as Partial<ProviderView>)]
    expect(providerAvailability('on', providers)).toBe('available')
    expect(providerAvailability('off', providers)).toBe('disabled')
    expect(providerAvailability('shipped', providers)).toBe('removed')
    expect(providerAvailability('gone', providers)).toBe('removed')
    // Switched on without being added (as an import or the bridge can do): the engine runs it, so it is available.
    expect(providerAvailability('turnedOn', providers)).toBe('available')
  })
})

describe('unavailableTierRows', () => {
  it('lists the levels whose provider is gone or off, and ignores rows of levels that no longer exist', () => {
    const providers = [provider('a'), provider('off', { enabled: false })]
    const rows = { strong: { providerId: 'gone' }, balanced: { providerId: 'a' }, fast: { providerId: 'off' }, 'level-old': { providerId: 'gone' } }
    expect(unavailableTierRows(rows, providers, modelLevels())).toEqual([
      { tier: 'strong', providerId: 'gone', reason: 'removed' },
      { tier: 'fast', providerId: 'off', reason: 'disabled' }
    ])
    expect(unavailableTierRows(undefined, providers)).toEqual([])
  })
})

describe('providerBlockers', () => {
  const providers = [provider('a'), provider('b')]

  it('blocks on the factory’s own provider and on a step’s provider when they are gone', () => {
    const steps = [plan, { ...code, providerId: 'old' }]
    expect(providerBlockers(factory({ providerId: 'gone', steps }), providers)).toEqual([
      { providerId: 'gone', reason: 'removed', where: 'factory' },
      { providerId: 'old', reason: 'removed', where: 'step' }
    ])
  })

  it('blocks on a preset row only for a level a step reaches', () => {
    // A plan step sits on "Most capable" by default, so only the strong row matters.
    const tierModels = { strong: { providerId: 'gone' }, fast: { providerId: 'gone2' } }
    expect(providerBlockers(factory({ tierModels }), providers, { levels: modelLevels() })).toEqual([
      { providerId: 'gone', reason: 'removed', where: 'level', tier: 'strong' }
    ])
  })

  it('counts the level a loop escalates to', () => {
    const loop = { id: 'l', kind: 'loop', title: 'Loop', gate: 'none', maxIterations: 3, escalateAfter: 1, steps: [{ ...code, tier: 'fast' }] } as unknown as Step
    const tierModels = { strong: { providerId: 'gone' } }
    const blockers = providerBlockers(factory({ steps: [loop], tierModels }), providers, { levels: modelLevels() })
    expect(blockers.map((b) => b.tier)).toEqual(['strong'])
  })

  it('ignores preset rows for one model, a step with its own provider and a step with a fixed model', () => {
    const tierModels = { strong: { providerId: 'gone' } }
    expect(providerBlockers(factory({ tierModels, modelStrategy: 'single' }), providers)).toEqual([])
    expect(providerBlockers(factory({ tierModels, steps: [{ ...plan, providerId: 'a' }] }), providers)).toEqual([])
    expect(providerBlockers(factory({ tierModels, steps: [{ ...plan, model: 'fixed-model' }] }), providers)).toEqual([])
  })

  it('finds nothing when every provider is there', () => {
    expect(providerBlockers(factory({ providerId: 'a', tierModels: { strong: { providerId: 'b' } } }), providers)).toEqual([])
  })
})

describe('runBlockers (the renderer’s view, preset models included)', () => {
  it('reads the models of the built-in preset the factory follows', () => {
    const settings = { defaultProviderId: 'a', providerTierModels: undefined, builtInPresetModels: { balanced: { strong: { providerId: 'gone' } } } }
    const blockers = runBlockers(factory({ modelPreset: 'balanced' }), [provider('a')], settings)
    expect(blockers).toEqual([{ providerId: 'gone', reason: 'removed', where: 'level', tier: 'strong' }])
    expect(describeBlocker(blockers[0]!, [provider('a')], modelLevels())).toMatch(/“Most capable”.*gone was deleted.*Settings → Models/)
  })

  it('makes the factory not ready, asking for another provider', () => {
    expect(readiness({ task: 'Do it', steps: [plan] }, true, true)).toMatchObject({ missing: ['Choose another provider'] })
  })
})

describe('providerUsage and deleteImpactLines', () => {
  const factories = [
    { name: 'Own', providerId: 'x', tierModels: undefined, steps: [plan], archivedAt: undefined },
    { name: 'Row', providerId: undefined, tierModels: { fast: { providerId: 'x' } }, steps: [plan], archivedAt: undefined },
    { name: 'Nested', providerId: undefined, tierModels: undefined, steps: [{ ...plan, kind: 'loop', steps: [{ ...code, providerId: 'x' }] } as unknown as Step], archivedAt: undefined },
    { name: 'Archived', providerId: 'x', tierModels: undefined, steps: [plan], archivedAt: 1 },
    { name: 'Other', providerId: 'y', tierModels: undefined, steps: [plan], archivedAt: undefined }
  ]
  const settings = {
    defaultProviderId: 'x',
    factoryDefaults: { providerId: 'x' },
    builtInPresetModels: { quality: { strong: { providerId: 'x' } } },
    savedPresets: [{ name: 'Mine', tierModels: { balanced: { providerId: 'x' } } }, { name: 'Theirs', tierModels: undefined }]
  }

  it('finds every place that names the provider, archived factories left out', () => {
    expect(providerUsage('x', settings, factories)).toEqual({
      appDefault: true,
      newFactoryDefault: true,
      presets: ['Quality', 'Mine'],
      factories: ['Own', 'Row', 'Nested']
    })
  })

  it('says what deleting it affects, and nothing when it is unused', () => {
    const lines = deleteImpactLines(providerUsage('x', settings, factories))
    expect(lines.join('\n')).toMatch(/default provider/)
    expect(lines.join('\n')).toMatch(/Presets that give it a level: Quality, Mine/)
    expect(lines.join('\n')).toMatch(/Factories that use it: Own, Row, Nested/)
    expect(lines.at(-1)).toMatch(/choose another provider first/)
    expect(deleteImpactLines(providerUsage('z', settings, factories))).toEqual([])
  })
})
