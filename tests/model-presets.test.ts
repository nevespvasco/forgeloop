import { describe, expect, it } from 'vitest'
import { FactorySchema, SettingsSchema, type SavedPreset, type Step } from '../src/shared/domain'
import { applyFactoryDefaults } from '../src/shared/factory-defaults-helpers'
import {
  applyPresetTiers,
  deriveKindTiers,
  effectiveStepTier,
  hasFixedModel,
  isBuiltInPreset,
  matchingPreset,
  PRESET_TIERS,
  presetKindTiers,
  presetName,
  presetTierChanges,
  tierForKind,
  withPresetModels,
  withPresetTier
} from '../src/shared/model-presets'
import { RECOMMENDED_TIERS } from '../src/shared/model-strategy'
import { exportFactory, importFactory } from '../src/core/portability'
import { stableFlowJson } from '../src/core/project-flows'
import { factory, step } from './engine-helpers'

const KINDS = ['plan', 'generate', 'review', 'refine', 'test', 'document', 'custom'] as const
const steps = (): Step[] => [
  step({ id: 'p', kind: 'plan', prompt: 'p' }),
  step({ id: 'cmd', kind: 'command', prompt: '', command: 'ls' }),
  step({ id: 'l', kind: 'loop', prompt: '', title: 'Loop', steps: [step({ id: 'g', kind: 'generate', prompt: 'g' }), step({ id: 'r', kind: 'review', prompt: 'r' })] }),
  step({ id: 'd', kind: 'document', prompt: 'd' })
]
const tiers = (list: readonly Step[]): Record<string, string | undefined> =>
  Object.fromEntries(list.flatMap((s) => (s.steps ? s.steps.map((c) => [c.id, c.tier]) : [[s.id, s.tier]])))
const saved: SavedPreset = { id: 'preset_a', name: 'Careful', kindTiers: { review: 'strong', generate: 'strong' }, createdAt: 1 }

describe('built-in presets', () => {
  it('gives every kind of model step a tier, and Balanced is what an Auto step already resolves with', () => {
    for (const preset of ['economy', 'balanced', 'quality'] as const) expect(Object.keys(PRESET_TIERS[preset]).sort()).toEqual([...KINDS].sort())
    expect(RECOMMENDED_TIERS).toEqual(PRESET_TIERS.balanced)
    expect(PRESET_TIERS.economy).toMatchObject({ plan: 'balanced', review: 'balanced', generate: 'fast', document: 'fast', custom: 'fast' })
    expect(PRESET_TIERS.quality).toMatchObject({ plan: 'strong', generate: 'strong', document: 'balanced' })
  })

  it('reads ids: built-in, saved, and unknown (which is Balanced)', () => {
    expect(isBuiltInPreset('economy')).toBe(true)
    expect(isBuiltInPreset('preset_a')).toBe(false)
    expect(presetKindTiers('quality').generate).toBe('strong')
    expect(presetKindTiers('preset_a', [saved])).toMatchObject({ review: 'strong', generate: 'strong', document: 'fast', test: 'balanced' }) // the gaps come from Balanced
    expect(presetKindTiers('gone', [saved])).toEqual(PRESET_TIERS.balanced)
    expect(presetName('economy')).toBe('Economy')
    expect(presetName('preset_a', [saved])).toBe('Careful')
    expect(presetName('gone', [saved])).toBe('Balanced')
  })
})

describe('applying a preset', () => {
  it('writes the tier on every model step, loop bodies included, and leaves commands and containers alone', () => {
    const out = applyPresetTiers(steps(), PRESET_TIERS.economy, 'Economy')
    expect(tiers(out)).toEqual({ p: 'balanced', cmd: undefined, g: 'fast', r: 'balanced', d: 'fast' })
    expect(out[0]).toMatchObject({ tierReason: 'From the Economy preset.' })
    expect(out[2]).not.toHaveProperty('tier')
  })

  it('keeps tiers a step already has when asked, and does not touch the input', () => {
    const input = [step({ id: 'a', kind: 'plan', prompt: 'a', tier: 'fast', tierReason: 'mine' }), step({ id: 'b', kind: 'generate', prompt: 'b' })]
    const out = applyPresetTiers(input, PRESET_TIERS.quality, 'Quality', { onlyUntiered: true })
    expect(out[0]).toMatchObject({ tier: 'fast', tierReason: 'mine' })
    expect(out[1]).toMatchObject({ tier: 'strong' })
    expect(input[1]).not.toHaveProperty('tier')
  })

  it('gives a new step, and the children of a new loop, the preset tier for their kind', () => {
    expect(withPresetTier(step({ id: 'n', kind: 'test', prompt: 't' }), PRESET_TIERS.economy, 'Economy')).toMatchObject({ tier: 'fast' })
    const loop = withPresetTier(step({ id: 'l', kind: 'loop', prompt: '', steps: [step({ id: 'x', kind: 'refine', prompt: 'x' })] }), PRESET_TIERS.quality, 'Quality')
    expect(loop.steps?.[0]).toMatchObject({ tier: 'strong' })
    expect(tierForKind('command', PRESET_TIERS.quality)).toBeUndefined()
  })

  it('lists what a preset would change, against what each step resolves with now', () => {
    const list = steps()
    list[0] = { ...list[0]!, tier: 'fast' }
    expect(presetTierChanges(list, PRESET_TIERS.balanced).map((c) => [c.id, c.parent, c.from, c.to])).toEqual([['p', undefined, 'fast', 'strong']])
    // An untiered review resolves as strong (its kind's usual tier), so Quality changes the writing steps only.
    expect(presetTierChanges(steps(), PRESET_TIERS.quality).map((c) => c.id)).toEqual(['g', 'd'])
    expect(presetTierChanges(steps(), PRESET_TIERS.quality).find((c) => c.id === 'g')).toMatchObject({ parent: 'Loop', from: 'balanced', to: 'strong' })
  })
})

describe('which preset the steps match', () => {
  it('treats a step without a tier as the tier its kind usually needs', () => {
    expect(effectiveStepTier({ kind: 'review' })).toBe('strong')
    expect(effectiveStepTier({ kind: 'command' })).toBeUndefined()
    expect(matchingPreset(steps(), undefined)).toBe('balanced')
  })

  it('finds the preset that was applied, then falls back to Custom after a hand edit', () => {
    const eco = applyPresetTiers(steps(), PRESET_TIERS.economy, 'Economy')
    expect(matchingPreset(eco, 'economy')).toBe('economy')
    expect(matchingPreset(eco, undefined)).toBe('economy') // a stored id is not needed to recognise a built-in one
    const edited = eco.map((s) => (s.id === 'd' ? { ...s, tier: 'strong' as const } : s))
    expect(matchingPreset(edited, 'economy')).toBe('custom')
  })

  it('prefers the stored preset when two fit, and recognises saved presets', () => {
    const none = [step({ id: 'c', kind: 'command', prompt: '', command: 'ls' })]
    expect(matchingPreset(none, 'quality')).toBe('quality')
    const mine = applyPresetTiers(steps(), presetKindTiers('preset_a', [saved]), 'Careful')
    expect(matchingPreset(mine, 'preset_a', [saved])).toBe('preset_a')
    expect(matchingPreset(mine, undefined, [saved])).toBe('preset_a')
    // The stored id points at a deleted preset: steps that fit nothing else are Custom.
    expect(matchingPreset(mine, 'preset_a', [])).toBe('custom')
  })

  it('takes the most common tier per kind when saving, and Balanced for kinds with no steps', () => {
    const list = [
      step({ id: '1', kind: 'generate', prompt: '', tier: 'fast' }),
      step({ id: '2', kind: 'generate', prompt: '', tier: 'fast' }),
      step({ id: '3', kind: 'generate', prompt: '', tier: 'strong' }),
      step({ id: '4', kind: 'review', prompt: '', tier: 'fast' }),
      step({ id: '5', kind: 'review', prompt: '', tier: 'strong' })
    ]
    const derived = deriveKindTiers(list)
    expect(derived.generate).toBe('fast')
    expect(derived.review).toBe('strong') // a tie goes to the Balanced preset's tier when it is one of them
    expect(derived.document).toBe('fast')
    expect(deriveKindTiers([step({ id: 'x', kind: 'test', prompt: '', tier: 'fast' }), step({ id: 'y', kind: 'test', prompt: '', tier: 'strong' })]).test).toBe('balanced' === PRESET_TIERS.balanced.test ? 'strong' : 'fast')
  })
})

describe('new factories and exports', () => {
  it('writes the default preset on the steps of a new factory without overriding what a template chose', () => {
    const base = factory([step({ id: 'a', kind: 'plan', prompt: 'a', tier: 'fast' }), step({ id: 'b', kind: 'generate', prompt: 'b' })])
    const made = applyFactoryDefaults(base, { modelPreset: 'quality' })
    expect(made.modelPreset).toBe('quality')
    expect(made.steps.map((s) => s.tier)).toEqual(['fast', 'strong'])
    // The factory's own preset wins over the default; a saved preset is read from the list passed in.
    expect(applyFactoryDefaults({ ...base, modelPreset: 'economy' }, { modelPreset: 'quality' }).steps[1]?.tier).toBe('fast')
    expect(applyFactoryDefaults(base, { modelPreset: 'preset_a' }, [saved]).steps[1]?.tier).toBe('strong')
    // With no preset anywhere nothing is written: the steps stay on Auto.
    expect(applyFactoryDefaults(base, { modelStrategy: 'single' }).steps.map((s) => s.tier)).toEqual(['fast', undefined])
    expect(applyFactoryDefaults(base, undefined)).toBe(base)
  })

  it('exports and imports a built-in preset id, never one saved on this machine', () => {
    const built = FactorySchema.parse({ id: 'f', name: 'F', createdAt: 1, updatedAt: 1, modelPreset: 'economy' })
    const mine = FactorySchema.parse({ id: 'f', name: 'F', createdAt: 1, updatedAt: 1, modelPreset: 'preset_a' })
    expect(importFactory(exportFactory(built)).modelPreset).toBe('economy')
    expect(JSON.parse(exportFactory(mine)).factory.modelPreset).toBeUndefined()
    expect(importFactory(exportFactory(mine)).modelPreset).toBeUndefined()
    expect(JSON.parse(stableFlowJson(mine)).factory.modelPreset).toBeUndefined()
    expect(JSON.parse(stableFlowJson(built)).factory.modelPreset).toBe('economy')
  })

  it('bounds saved presets in Settings and drops a bad list instead of resetting the settings', () => {
    expect(SettingsSchema.parse({ savedPresets: [saved] }).savedPresets).toHaveLength(1)
    expect(SettingsSchema.parse({ savedPresets: [{ ...saved, name: 'x'.repeat(41) }] }).savedPresets).toBeUndefined()
    expect(SettingsSchema.parse({ savedPresets: Array.from({ length: 21 }, (_, i) => ({ ...saved, id: `p${i}` })) }).savedPresets).toBeUndefined()
    expect(SettingsSchema.parse({ providerTierModels: { 'bad id!': { strong: 'x' } } }).providerTierModels).toBeUndefined()
  })

  describe('models carried by a saved preset (ADR-0059)', () => {
    const careful: SavedPreset = { id: 'preset_c', name: 'Careful', kindTiers: {}, tierModels: { strong: { providerId: 'cli', model: 'opus' } }, createdAt: 1 }
    const plain: SavedPreset = { id: 'preset_p', name: 'Plain', kindTiers: {}, createdAt: 1 }
    const base = FactorySchema.parse({ id: 'f', name: 'F', createdAt: 1, updatedAt: 1, tierModels: { fast: { model: 'own' } } })

    it('replaces the factory’s own rows with the preset’s when the factory is on that preset', () => {
      const out = withPresetModels({ ...base, modelPreset: 'preset_c' }, [careful, plain])
      expect(out.tierModels).toEqual({ strong: { providerId: 'cli', model: 'opus' } })
    })

    it('does not share the preset’s object with the factory', () => {
      const out = withPresetModels({ ...base, modelPreset: 'preset_c' }, [careful])
      out.tierModels!.strong!.model = 'changed'
      expect(careful.tierModels?.strong?.model).toBe('opus')
    })

    it('leaves the factory alone for a preset without models, a built-in, an unknown id or no preset', () => {
      for (const modelPreset of ['preset_p', 'economy', 'preset_gone', undefined]) {
        const f = { ...base, modelPreset }
        expect(withPresetModels(f, [careful, plain])).toBe(f)
      }
      expect(withPresetModels({ ...base, modelPreset: 'preset_c' }, undefined).tierModels).toEqual(base.tierModels)
    })

    it('keeps a saved preset’s models through Settings parsing', () => {
      expect(SettingsSchema.parse({ savedPresets: [careful] }).savedPresets?.[0]?.tierModels).toEqual(careful.tierModels)
    })
  })
})

describe('steps with a fixed model', () => {
  const fixed = (): Step[] => [step({ id: 'p', kind: 'plan', prompt: 'p', providerId: 'cli', model: 'haiku' }), step({ id: 'g', kind: 'generate', prompt: 'g' })]

  it('are left out of presets: no tier written, no change listed, not counted for the match', () => {
    expect(hasFixedModel({ model: ' haiku ' })).toBe(true)
    expect(hasFixedModel({ model: '  ' })).toBe(false)
    const applied = applyPresetTiers(fixed(), PRESET_TIERS.economy, 'Economy')
    expect(applied[0]?.tier).toBeUndefined()
    expect(applied[1]?.tier).toBe('fast')
    expect(presetTierChanges(fixed(), PRESET_TIERS.quality).map((c) => c.id)).toEqual(['g'])
    // Plan would be "strong" under Balanced and "balanced" under Economy; the fixed one does not decide.
    expect(matchingPreset(applyPresetTiers(fixed(), PRESET_TIERS.economy, 'Economy'), 'economy')).toBe('economy')
  })
})
