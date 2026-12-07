import { describe, expect, it } from 'vitest'
import { FactorySchema, SettingsSchema, type ModelLevel, type Step } from '../src/shared/domain'
import { BUILT_IN_LEVELS, MAX_MODEL_LEVELS, isBuiltInTier, isLocalLevel, levelLabel, modelLevels } from '../src/shared/domain-helpers'
import { explainModelSource, resolveStepModel, tierFit, type ProviderLike } from '../src/shared/model-strategy'
import { stripLocalLevelRows, stripLocalLevels, withPresetModels } from '../src/shared/model-presets'
import { exportFactory, importFactory } from '../src/core/portability'
import { stableFlowJson } from '../src/core/project-flows'
import { levelNameProblem, levelUsage, toStoredLevels, withoutLevel } from '../src/renderer/src/features/models/levelHelpers'
import { describeTierModels } from '../src/renderer/src/lib/modelStrategy'
import { factory, step } from './engine-helpers'

const provider = (id: string, extra: Partial<ProviderLike> = {}): ProviderLike => ({
  id, name: id.toUpperCase(), kind: 'openai-compatible', enabled: true, defaultModel: `${id}-default`, models: [], ...extra
})
const P = [provider('alpha'), provider('beta')]
const F = { providerId: undefined, model: undefined, modelStrategy: undefined, tierModels: undefined }
const deep: ModelLevel = { id: 'level-deep', label: 'Deep reasoning', description: 'Hard design calls' }

describe('levels (ADR-0060)', () => {
  it('start as the three built-in ones, renamed on request, with the user’s own after them', () => {
    expect(modelLevels(undefined).map((l) => [l.id, l.label])).toEqual([['strong', 'Most capable'], ['balanced', 'Balanced'], ['fast', 'Fast and cheap']])
    const levels = modelLevels([{ id: 'fast', label: 'Cheap', description: 'Docs' }, deep, { id: 'bogus', label: 'Ignored' }])
    expect(levels.map((l) => l.label)).toEqual(['Most capable', 'Balanced', 'Cheap', 'Deep reasoning'])
    expect(levels.find((l) => l.id === 'fast')?.description).toBe('Docs')
    expect(levels.find((l) => l.id === 'strong')?.description).toBe(BUILT_IN_LEVELS.strong.description)
  })

  it('never lists more than the maximum', () => {
    const many = Array.from({ length: 20 }, (_, i): ModelLevel => ({ id: `level-${i}`, label: `L${i}` }))
    expect(modelLevels(many)).toHaveLength(MAX_MODEL_LEVELS)
  })

  it('names a level as written, and an unknown id as it is', () => {
    expect(levelLabel('strong')).toBe('Most capable')
    expect(levelLabel('level-deep', [deep])).toBe('Deep reasoning')
    expect(levelLabel('level-gone', [deep])).toBe('level-gone')
    expect(isBuiltInTier('fast')).toBe(true)
    expect(isLocalLevel('level-x')).toBe(true)
    expect(isLocalLevel('fast')).toBe(false)
  })

  it('are stored only where they differ from the shipped ones', () => {
    expect(toStoredLevels(modelLevels(undefined))).toBeUndefined()
    const renamed = modelLevels([{ id: 'balanced', label: 'Everyday' }, deep])
    expect(toStoredLevels(renamed)?.map((l) => l.id)).toEqual(['balanced', 'level-deep'])
  })

  it('check a new name against the other levels, ignoring case', () => {
    expect(levelNameProblem('', [])).toMatch(/name/)
    expect(levelNameProblem('x'.repeat(41), [])).toMatch(/at most 40/)
    expect(levelNameProblem(' balanced ', ['Balanced'])).toMatch(/already/)
    expect(levelNameProblem('Deep', ['Balanced'])).toBeUndefined()
  })
})

describe('levels in Settings and factories', () => {
  it('parse in Settings, and an invalid list is dropped without losing the rest', () => {
    const ok = SettingsSchema.parse({ modelLevels: [deep], builtInPresetModels: { economy: { fast: { providerId: 'a', model: 'm' } } } })
    expect(ok.modelLevels).toEqual([deep])
    expect(ok.builtInPresetModels?.economy?.fast?.model).toBe('m')
    const bad = SettingsSchema.parse({ modelLevels: [{ id: 'not a level', label: 'x' }], builtInPresetModels: { nonsense: {} }, defaultProviderId: 'a' })
    expect(bad.modelLevels).toBeUndefined()
    expect(bad.builtInPresetModels).toBeUndefined()
    expect(bad.defaultProviderId).toBe('a')
    expect(SettingsSchema.parse({}).modelLevels).toBeUndefined()
  })

  it('accept a step and a tier row on a level the user made, and refuse a made-up id', () => {
    const f = FactorySchema.parse({ id: 'f', name: 'F', createdAt: 1, updatedAt: 1, steps: [step({ id: 'a', prompt: 'a', tier: 'level-deep' })], tierModels: { 'level-deep': { providerId: 'alpha' } } })
    expect(f.steps[0]?.tier).toBe('level-deep')
    expect(FactorySchema.safeParse({ id: 'f', name: 'F', createdAt: 1, updatedAt: 1, steps: [step({ id: 'a', prompt: 'a', tier: 'whatever' })] }).success).toBe(false)
  })
})

describe('resolving a level the user made', () => {
  const levels = modelLevels([deep])

  it('takes the preset’s row, so one preset can use a different provider for each level', () => {
    const mixed = { ...F, providerId: 'alpha', tierModels: { 'level-deep': { providerId: 'beta', model: 'b-deep' }, balanced: { providerId: 'alpha', model: 'a-mid' } } }
    expect(resolveStepModel({ step: { kind: 'plan', tier: 'level-deep' }, factory: mixed, providers: P, levels })).toMatchObject({ providerId: 'beta', model: 'b-deep', source: { provider: 'factory-tier', tier: 'level-deep' } })
    expect(resolveStepModel({ step: { kind: 'generate', tier: 'balanced' }, factory: mixed, providers: P, levels })).toMatchObject({ providerId: 'alpha', model: 'a-mid' })
  })

  it('reads the provider’s table row for it, and falls back to the provider’s default without one', () => {
    const base = { step: { kind: 'plan' as const, tier: 'level-deep' }, factory: { ...F, providerId: 'alpha' }, providers: P, levels }
    expect(resolveStepModel({ ...base, providerTierModels: { alpha: { 'level-deep': 'a-table' } } })).toMatchObject({ model: 'a-table', source: { model: 'provider-tier' } })
    const none = resolveStepModel(base)
    expect(none).toMatchObject({ model: 'alpha-default', source: { model: 'provider-default' } })
    expect(none.source.notes?.[0]).toContain('deep reasoning')
  })

  it('treats a level that no longer exists as Auto, with a note, and never breaks the step', () => {
    const r = resolveStepModel({ step: { kind: 'plan', tier: 'level-gone' }, factory: { ...F, providerId: 'alpha', tierModels: { 'level-gone': { providerId: 'beta' } } }, providers: P, levels })
    expect(r.providerId).toBe('alpha')
    expect(r.source).toMatchObject({ tier: 'strong', tierFromKind: true })
    expect(r.source.notes?.[0]).toContain('level-gone')
  })

  it('has no suggested model for it, whatever the provider', () => {
    expect(tierFit(provider('claude', { kind: 'cli', command: 'claude' }), 'level-deep').score).toBe(0)
  })

  it('shows a level by its name in the explanation', () => {
    const r = resolveStepModel({ step: { kind: 'plan', tier: 'level-deep' }, factory: { ...F, tierModels: { 'level-deep': { providerId: 'beta' } } }, providers: P, levels })
    expect(explainModelSource(r.source, levels)).toContain('deep reasoning')
  })
})

describe('models of a built-in preset', () => {
  const base = FactorySchema.parse({ id: 'f', name: 'F', createdAt: 1, updatedAt: 1, tierModels: { fast: { model: 'own' } } })
  const built = { economy: { fast: { providerId: 'beta', model: 'b-fast' } }, balanced: { strong: { providerId: 'alpha', model: 'a-strong' } } }

  it('replace the factory’s own rows for a factory on that preset', () => {
    expect(withPresetModels({ ...base, modelPreset: 'economy' }, undefined, built).tierModels).toEqual({ fast: { providerId: 'beta', model: 'b-fast' } })
  })

  it('apply to a factory with no preset, which follows Balanced', () => {
    expect(withPresetModels(base, undefined, built).tierModels).toEqual({ strong: { providerId: 'alpha', model: 'a-strong' } })
  })

  it('leave a preset without models, a saved preset and an empty row alone', () => {
    const quality = { ...base, modelPreset: 'quality' }
    expect(withPresetModels(quality, undefined, built)).toBe(quality)
    expect(withPresetModels({ ...base, modelPreset: 'economy' }, undefined, { economy: {} }).tierModels).toEqual(base.tierModels)
    const saved = withPresetModels({ ...base, modelPreset: 'preset_x' }, [{ id: 'preset_x', tierModels: { strong: { providerId: 'beta' } } }], built)
    expect(saved.tierModels).toEqual({ strong: { providerId: 'beta' } })
  })

  it('do not share objects with the settings', () => {
    const out = withPresetModels({ ...base, modelPreset: 'economy' }, undefined, built)
    out.tierModels!.fast!.model = 'changed'
    expect(built.economy.fast.model).toBe('b-fast')
  })
})

describe('levels the user made stay on this machine', () => {
  const steps = (): Step[] => [
    step({ id: 'a', prompt: 'a', kind: 'plan', tier: 'level-deep', tierReason: 'hard' }),
    step({ id: 'l', prompt: '', kind: 'loop', steps: [step({ id: 'b', prompt: 'b', kind: 'generate', tier: 'level-deep' }), step({ id: 'c', prompt: 'c', kind: 'review', tier: 'strong', tierReason: 'why' })] })
  ]

  it('strips them from steps and rows, built-in levels kept', () => {
    const out = stripLocalLevels(steps())
    expect(out[0]).not.toHaveProperty('tier')
    expect(out[0]).not.toHaveProperty('tierReason')
    expect(out[1]?.steps?.[0]).not.toHaveProperty('tier')
    expect(out[1]?.steps?.[1]).toMatchObject({ tier: 'strong', tierReason: 'why' })
    expect(stripLocalLevelRows({ 'level-deep': { model: 'x' }, fast: { model: 'y' } })).toEqual({ fast: { model: 'y' } })
    expect(stripLocalLevelRows({ 'level-deep': { model: 'x' } })).toBeUndefined()
  })

  it('are left out of an export, a committed flow file and an import', () => {
    const f = factory(steps(), { tierModels: { 'level-deep': { providerId: 'beta' }, fast: { model: 'y' } } })
    for (const text of [exportFactory(f), stableFlowJson(f)]) {
      expect(text).not.toContain('level-deep')
      expect(text).toContain('"strong"')
    }
    // A file that did carry one (an older or hand-made file) loses it on import.
    const imported = importFactory(JSON.stringify({ format: 'forgeloop.workflow', schemaVersion: 1, exportedAt: 0, factory: f }))
    expect(JSON.stringify(imported)).not.toContain('level-deep')
    expect(imported.tierModels).toEqual({ fast: { model: 'y' } })
  })
})

describe('using and deleting a level', () => {
  const settings = {
    modelLevels: [deep],
    providerTierModels: { alpha: { 'level-deep': 'a-deep', fast: 'a-fast' }, beta: { 'level-deep': 'b-deep' } },
    savedPresets: [{ id: 'preset_a', name: 'A', kindTiers: { plan: 'level-deep', review: 'strong' }, tierModels: { 'level-deep': { providerId: 'beta' }, fast: { providerId: 'alpha' } }, createdAt: 1 }],
    builtInPresetModels: { economy: { 'level-deep': { providerId: 'beta' } } }
  }

  it('counts the presets and factories that rely on it', () => {
    const f = factory([step({ id: 'a', prompt: 'a', kind: 'plan', tier: 'level-deep' })])
    expect(levelUsage('level-deep', settings, [f, { ...f, archivedAt: 1 }])).toEqual({ presets: 2, factories: 1 })
    expect(levelUsage('level-other', settings, [f])).toEqual({ presets: 0, factories: 0 })
  })

  it('removes it everywhere in Settings and sends a preset’s kinds of step back to the Balanced level', () => {
    const out = withoutLevel(settings, 'level-deep')
    expect(out.modelLevels).toBeUndefined()
    expect(out.providerTierModels).toEqual({ alpha: { fast: 'a-fast' } })
    expect(out.builtInPresetModels).toBeUndefined()
    expect(out.savedPresets?.[0]).toMatchObject({ kindTiers: { plan: 'strong', review: 'strong' }, tierModels: { fast: { providerId: 'alpha' } } })
  })

  it('describes the models of a preset by level name, leaving out rows of a level that is gone', () => {
    const providers = [{ id: 'alpha', name: 'Alpha', enabled: true }, { id: 'beta', name: 'Beta', enabled: true }, { id: 'off', name: 'Off', enabled: false }] as never
    const levels = modelLevels([deep])
    expect(describeTierModels({ strong: { providerId: 'alpha', model: 'm1' }, 'level-deep': { providerId: 'beta' }, 'level-gone': { providerId: 'beta' } }, providers, levels))
      .toBe('Most capable: Alpha · m1; Deep reasoning: Beta')
    // A provider that was deleted or switched off is still named, and marked.
    expect(describeTierModels({ strong: { providerId: 'gone' }, fast: { providerId: 'off' } }, providers, levels))
      .toBe('Most capable: gone (deleted); Fast and cheap: Off (disabled)')
  })
})
