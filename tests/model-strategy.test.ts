import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FactorySchema, SettingsSchema, type ProviderConfig, type ProviderTierModels, type RunEvent, type TierModels } from '../src/shared/domain'
import {
  cleanTierModels,
  explainModelSource,
  recommendedTierModels,
  resolveStepModel,
  firstReadyProvider,
  isLocalProvider,
  modelSize,
  modelTier,
  providerTierModel,
  tierFit,
  type ProviderLike
} from '../src/shared/model-strategy'
import { PRESET_PROVIDERS } from '../src/core/providers/presets'
import { ProviderRegistry } from '../src/core/providers/registry'
import type { SecretStore } from '../src/core/store/secrets'
import { ProviderStore, RunStore, SettingsStore } from '../src/core/store/stores'
import { RunManager } from '../src/core/engine/run-manager'
import { exportFactory, importFactory } from '../src/core/portability'
import { factory, scripted, step } from './engine-helpers'
import { tempDir } from './helpers'

const provider = (id: string, extra: Partial<ProviderLike> = {}): ProviderLike => ({
  id, name: id.toUpperCase(), kind: 'openai-compatible', enabled: true, defaultModel: `${id}-default`, models: [], ...extra
})
const P = [provider('alpha'), provider('beta'), provider('gamma'), provider('off', { enabled: false })]
const F = { providerId: undefined, model: undefined, modelStrategy: undefined, tierModels: undefined }

describe('resolveStepModel', () => {
  it('needs no model on the factory: a tier decides from the provider, and without a tier the provider default is used', () => {
    const claudeCli = provider('claude', { kind: 'cli', command: 'claude', defaultModel: '' })
    const plain = { ...F, providerId: 'claude' }
    // Tiered (a preset): the CLI takes the alias of the tier, nothing named on the factory.
    expect(resolveStepModel({ step: { kind: 'plan' }, factory: plain, providers: [claudeCli] })).toMatchObject({ providerId: 'claude', model: 'opus', source: { model: 'tier-suggested' } })
    expect(resolveStepModel({ step: { kind: 'generate' }, factory: plain, providers: [claudeCli] })).toMatchObject({ model: 'sonnet' })
    // A provider with no models and no table row falls back to its own default, and with none the CLI picks (no model at all).
    expect(resolveStepModel({ step: { kind: 'plan' }, factory: { ...F, providerId: 'alpha' }, providers: P })).toMatchObject({ model: 'alpha-default', source: { model: 'provider-default' } })
    expect(resolveStepModel({ step: { kind: 'plan' }, factory: plain, providers: [{ ...claudeCli, kind: 'openai-compatible', command: undefined }] }).model).toBeUndefined()
    // One model for every step: the factory's model is the one that applies.
    expect(resolveStepModel({ step: { kind: 'plan' }, factory: { ...plain, modelStrategy: 'single', model: 'haiku' }, providers: [claudeCli] })).toMatchObject({ model: 'haiku', source: { model: 'factory' } })
  })

  it('uses the step override first, with the provider default model when the step names no model', () => {
    const r = resolveStepModel({
      step: { kind: 'plan', providerId: 'beta' },
      override: { providerId: 'gamma', model: 'g' },
      factory: { ...F, providerId: 'alpha', model: 'a', tierModels: { strong: { providerId: 'gamma', model: 'gk' } } },
      providers: P
    })
    expect(r).toMatchObject({ providerId: 'beta', model: 'beta-default', source: { provider: 'step', model: 'provider-default' } })
  })

  it('walks step > run > factory tier row > factory provider > app default > first ready provider', () => {
    const base = {
      factory: { ...F, providerId: 'alpha', model: 'a-model', tierModels: { strong: { providerId: 'beta', model: 'b-model' } } },
      providerTierModels: { alpha: { strong: 'a-strong' }, gamma: { balanced: 'g-balanced' } } satisfies ProviderTierModels,
      defaultProviderId: 'gamma',
      providers: P
    }
    expect(resolveStepModel({ ...base, step: { kind: 'plan' }, override: { providerId: 'alpha', model: 'run' } })).toMatchObject({ providerId: 'alpha', model: 'run', source: { provider: 'run', model: 'run' } })
    expect(resolveStepModel({ ...base, step: { kind: 'plan' } })).toMatchObject({ providerId: 'beta', model: 'b-model', source: { provider: 'factory-tier', model: 'factory-tier', tier: 'strong' } })
    // No factory row for the balanced tier: the factory's provider, and its own table has no balanced row either.
    expect(resolveStepModel({ ...base, step: { kind: 'generate' } })).toMatchObject({ providerId: 'alpha', model: 'alpha-default', source: { provider: 'factory', model: 'tier-suggested', tier: 'balanced' } })
    // Without a factory provider the app default provider's own table answers.
    expect(resolveStepModel({ ...base, factory: F, step: { kind: 'generate' } })).toMatchObject({ providerId: 'gamma', model: 'g-balanced', source: { provider: 'app', model: 'provider-tier' } })
    expect(resolveStepModel({ ...base, factory: F, defaultProviderId: 'off', step: { kind: 'generate' } })).toMatchObject({ source: { provider: 'auto', model: 'provider-default' } })
    expect(resolveStepModel({ ...base, factory: F, defaultProviderId: 'off', autoProviderId: 'beta', step: { kind: 'generate' } })).toMatchObject({ providerId: 'beta', model: 'beta-default', source: { provider: 'auto' } })
  })

  it("uses the provider's model for the tier, then a model that suits it, then the factory's model, then the provider default", () => {
    const sized: ProviderLike = provider('sized', { models: ['sized-mini', 'sized-pro', 'sized-plain'], defaultModel: 'sized-plain' })
    const input = { step: { kind: 'plan' as const }, factory: { ...F, providerId: 'sized', model: 'mine' }, providers: [sized] }
    // an explicit row wins over everything
    expect(resolveStepModel({ ...input, providerTierModels: { sized: { strong: 'row-model' } } })).toMatchObject({ model: 'row-model', source: { provider: 'factory', model: 'provider-tier', tier: 'strong', tierFromKind: true } })
    // otherwise an exact fit from the provider's own list
    expect(resolveStepModel(input)).toMatchObject({ model: 'sized-pro', source: { model: 'tier-suggested' } })
    // a provider with nothing of that tier: the factory's model, then the default
    const plain = provider('plain', { models: ['plain-a'], defaultModel: 'plain-a' })
    expect(resolveStepModel({ ...input, providers: [plain], factory: { ...F, providerId: 'plain', model: 'mine' } })).toMatchObject({ model: 'mine', source: { provider: 'factory', model: 'factory' } })
    const noModel = resolveStepModel({ ...input, providers: [plain], factory: { ...F, providerId: 'plain' } })
    expect(noModel).toMatchObject({ model: 'plain-a', source: { model: 'provider-default' } })
    expect(noModel.source.notes?.[0]).toContain('No model is set for the most capable tier of PLAIN')
  })

  it('lets a model-only factory tier row change the model of the provider chosen below it', () => {
    const r = resolveStepModel({ step: { kind: 'document' }, factory: { ...F, providerId: 'alpha', model: 'a', tierModels: { fast: { model: 'small' } } }, providers: P })
    expect(r).toMatchObject({ providerId: 'alpha', model: 'small', source: { provider: 'factory', model: 'factory-tier' } })
    expect(explainModelSource(r.source)).toBe("factory default; model from this factory's tier row (fast and cheap, usual for this kind)")
    const stepModel = resolveStepModel({ step: { kind: 'plan', model: 'mine' }, factory: { ...F, tierModels: { strong: { providerId: 'beta', model: 'b' } } }, providers: P })
    expect(stepModel).toMatchObject({ providerId: 'beta', model: 'mine', source: { provider: 'factory-tier', model: 'step' } })
  })

  it('a step with its own tier uses it, and a loop that escalates resolves as strong', () => {
    const factory = { ...F, providerId: 'alpha', tierModels: { strong: { model: 's' }, fast: { model: 'f' } } }
    expect(resolveStepModel({ step: { kind: 'generate', tier: 'fast' }, factory, providers: P })).toMatchObject({ model: 'f', source: { tier: 'fast' } })
    const escalated = resolveStepModel({ step: { kind: 'generate', tier: 'fast' }, escalate: true, factory, providers: P })
    expect(escalated).toMatchObject({ model: 's', source: { tier: 'strong', escalated: true } })
    expect(explainModelSource(escalated.source)).toContain('escalated by the loop')
  })

  it('ignores tiers for the single strategy and for non-model steps', () => {
    const tierModels: TierModels = { strong: { providerId: 'beta' } }
    const single = resolveStepModel({ step: { kind: 'plan', tier: 'strong' }, factory: { ...F, providerId: 'alpha', model: 'm', modelStrategy: 'single', tierModels }, providers: P })
    expect(single).toMatchObject({ providerId: 'alpha', model: 'm', source: { provider: 'factory', model: 'factory' } })
    expect(single.source.notes?.[0]).toContain('Single model')
    expect(resolveStepModel({ step: { kind: 'command' }, factory: { ...F, providerId: 'alpha', tierModels }, providers: P }).providerId).toBe('alpha')
    expect(resolveStepModel({ factory: { ...F, providerId: 'alpha', tierModels }, providers: P }).providerId).toBe('alpha')
    expect(resolveStepModel({ step: { kind: 'plan' }, factory: { ...F, providerId: 'alpha', tierModels }, providers: P }).providerId).toBe('beta')
  })

  it('skips a factory tier row whose provider is gone or disabled, and says so', () => {
    const missing = resolveStepModel({ step: { kind: 'plan' }, factory: { ...F, providerId: 'alpha', tierModels: { strong: { providerId: 'ghost', model: 'x' } } }, providers: P })
    expect(missing.providerId).toBe('alpha')
    expect(missing.source.notes?.[0]).toContain('no longer exists')
    const disabled = resolveStepModel({ step: { kind: 'plan' }, factory: { ...F, providerId: 'alpha', tierModels: { strong: { providerId: 'off', model: 'y' } } }, providers: P })
    expect(disabled.providerId).toBe('alpha')
    expect(disabled.source.notes?.[0]).toContain('disabled')
  })

  it('keeps a missing step or factory provider for the caller to report', () => {
    expect(resolveStepModel({ step: { providerId: 'ghost' }, factory: F, providers: P }).providerId).toBe('ghost')
    expect(resolveStepModel({ factory: { ...F, providerId: 'ghost' }, providers: P }).source.provider).toBe('factory')
  })

  it('treats blank strings as unset', () => {
    const r = resolveStepModel({ step: { kind: 'plan', providerId: ' ', model: '' }, factory: { ...F, providerId: 'alpha', tierModels: { strong: { model: '  ' } } }, providers: P })
    expect(r).toMatchObject({ providerId: 'alpha', source: { provider: 'factory', model: 'provider-default' } })
  })

  it('explains a history entry written by an earlier version instead of printing "undefined"', () => {
    const legacy = { provider: 'app-kind', model: 'factory-kind' } as unknown as Parameters<typeof explainModelSource>[0]
    expect(explainModelSource(legacy)).not.toContain('undefined')
    expect(explainModelSource(legacy)).toContain('earlier version')
  })
})

describe('cleanTierModels', () => {
  it('drops blanks and empty entries', () => {
    expect(cleanTierModels({ strong: { providerId: ' a ', model: '' }, balanced: {}, fast: { model: 'h' } })).toEqual({ strong: { providerId: 'a' }, fast: { model: 'h' } })
    expect(cleanTierModels({ balanced: { model: ' ' } })).toBeUndefined()
    expect(cleanTierModels(undefined)).toBeUndefined()
  })
})

describe('modelTier', () => {
  it('reads the tier from the model name', () => {
    expect(modelTier('gpt-4.1-mini')).toBe('fast')
    expect(modelTier('o4-mini')).toBe('fast')
    expect(modelTier('gemini-3-flash-lite')).toBe('fast')
    expect(modelTier('gemini-3-pro-preview')).toBe('strong')
    expect(modelTier('o3')).toBe('strong')
    expect(modelTier('claude-opus-5-5')).toBe('strong')
    expect(modelTier('gpt-4.1')).toBe('balanced')
    expect(modelTier('gemini-3-flash')).toBe('balanced')
    expect(modelTier('qwen3:8b')).toBe('balanced')
    // the family names on the current OpenAI and Gemini model pages
    expect(modelTier('gpt-6.2-astra')).toBe('strong')
    expect(modelTier('gpt-6.2-sol')).toBe('balanced')
    expect(modelTier('gpt-6.1-terra')).toBe('fast')
    expect(modelTier('gpt-6-luna')).toBe('fast')
    expect(modelTier('gemini-4-carbon')).toBe('strong')
    expect(modelTier('gemini-4-hydrogen')).toBe('balanced')
    expect(modelTier('gemini-3.8-flash')).toBe('balanced')
    expect(modelTier('gemini-3.5-flash-lite')).toBe('fast')
  })
})

describe('recommendedTierModels', () => {
  const claudeCli = provider('claude-cli', { kind: 'cli', command: 'claude', defaultModel: '' })
  const claudeApi = provider('anthropic', { kind: 'anthropic-api', models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'], requiresKey: true, hasSecret: true })
  const codex = provider('codex-cli', { kind: 'cli', command: 'codex', defaultModel: '' })
  const gemini = provider('gemini-cli', { kind: 'cli', command: 'gemini', defaultModel: '', models: ['gemini-3-pro', 'gemini-3-flash', 'gemini-3-flash-lite'] })
  const ollama = provider('ollama', { defaultModel: '', models: ['qwen3:8b'], requiresKey: false })
  const TIERS = ['strong', 'balanced', 'fast'] as const
  const everyTierOn = (r: ReturnType<typeof recommendedTierModels>, id: string): boolean => TIERS.every((t) => r.mapping[t]?.providerId === id)

  it('maps the tiers onto the Claude CLI with aliases when it is the only provider', () => {
    const r = recommendedTierModels([claudeCli])
    expect(r.providers).toEqual([{ id: 'claude-cli', name: 'CLAUDE-CLI' }])
    expect(r.mapping).toEqual({
      strong: { providerId: 'claude-cli', model: 'opus' },
      balanced: { providerId: 'claude-cli', model: 'sonnet' },
      fast: { providerId: 'claude-cli', model: 'haiku' }
    })
    expect(r.unset).toEqual([])
  })

  it('uses full ids on the Claude API, and skips it without a key', () => {
    const r = recommendedTierModels([claudeApi])
    expect(r.mapping.strong).toEqual({ providerId: 'anthropic', model: 'claude-opus-5-5' })
    expect(r.mapping.balanced).toEqual({ providerId: 'anthropic', model: 'claude-sonnet-5-5' })
    expect(r.mapping.fast).toEqual({ providerId: 'anthropic', model: 'claude-haiku-5-5' })
    expect(tierFit({ ...claudeApi, models: [] }, 'strong').model).toBe('claude-opus-5-5')
    expect(recommendedTierModels([{ ...claudeApi, hasSecret: false }]).mapping).toEqual({})
  })

  it('gives every tier to a lone provider that is not Claude, using its own default model when it lists none', () => {
    const r = recommendedTierModels([codex])
    expect(everyTierOn(r, 'codex-cli')).toBe(true)
    expect(r.mapping.strong).toEqual({ providerId: 'codex-cli' })
    expect(r.providers).toHaveLength(1)
    expect(everyTierOn(recommendedTierModels([ollama]), 'ollama')).toBe(true)
    expect(recommendedTierModels([ollama]).mapping.fast).toEqual({ providerId: 'ollama', model: 'qwen3:8b' })
  })

  it('maps each shipped Codex, Gemini and OpenAI list onto the three tiers', () => {
    const shipped = (id: string): ProviderLike => ({ ...PRESET_PROVIDERS.find((p) => p.id === id)!, added: true, enabled: true, hasSecret: true })
    const pick = (id: string) => recommendedTierModels([shipped(id)]).mapping
    expect(pick('codex-cli')).toMatchObject({ strong: { model: 'gpt-6.2-astra' }, balanced: { model: 'gpt-6.2-sol' }, fast: { model: 'gpt-6.1-terra' } })
    expect(pick('openai')).toMatchObject({ strong: { model: 'gpt-6.2-astra' }, balanced: { model: 'gpt-6.2-sol' }, fast: { model: 'gpt-6.1-terra' } })
    expect(pick('gemini-cli')).toMatchObject({ strong: { model: 'gemini-3.1-pro-preview' }, balanced: { model: 'gemini-3.8-flash' }, fast: { model: 'gemini-3.5-flash-lite' } })
  })

  it('picks the model of the right tier from a provider that lists several', () => {
    const r = recommendedTierModels([gemini])
    expect(r.mapping.strong).toEqual({ providerId: 'gemini-cli', model: 'gemini-3-pro' })
    expect(r.mapping.balanced).toEqual({ providerId: 'gemini-cli', model: 'gemini-3-flash' })
    expect(r.mapping.fast).toEqual({ providerId: 'gemini-cli', model: 'gemini-3-flash-lite' })
  })

  const shipped = (id: string): ProviderLike => ({ ...PRESET_PROVIDERS.find((p) => p.id === id)!, added: true, enabled: true, hasSecret: true })
  const ids = (r: ReturnType<typeof recommendedTierModels>): (string | undefined)[] => TIERS.map((t) => r.mapping[t]?.providerId)

  it('gives the most capable level to the default provider and spreads the rest over providers that fit as well', () => {
    expect(ids(recommendedTierModels([shipped('claude-cli'), shipped('codex-cli')], 'codex-cli'))[0]).toBe('codex-cli')
    expect(ids(recommendedTierModels([shipped('claude-cli'), shipped('codex-cli')], 'claude-cli'))[0]).toBe('claude-cli')
    const r = recommendedTierModels([shipped('claude-cli'), shipped('codex-cli'), shipped('gemini-cli')], 'claude-cli')
    expect(r.mapping).toEqual({
      strong: { providerId: 'claude-cli', model: 'opus' },
      balanced: { providerId: 'codex-cli', model: 'gpt-6.2-sol' },
      fast: { providerId: 'gemini-cli', model: 'gemini-3.5-flash-lite' }
    })
    expect(r.message).toContain('Spreads')
    expect(r.reasons.balanced).toContain('fits as well as')
  })

  it('finds the best models without any Claude provider', () => {
    const r = recommendedTierModels([shipped('codex-cli'), shipped('gemini-cli')], 'gemini-cli')
    expect(r.mapping.strong).toEqual({ providerId: 'gemini-cli', model: 'gemini-3.1-pro-preview' })
    expect(new Set(ids(r)).size).toBe(2)
    expect(r.unset).toEqual([])
  })

  it('ranks local models by their size when their names say nothing else', () => {
    const local = provider('ollama', { defaultModel: '', models: ['qwen3:8b', 'qwen3:32b', 'llama3.1:70b'], requiresKey: false })
    expect(recommendedTierModels([local]).mapping).toEqual({
      strong: { providerId: 'ollama', model: 'llama3.1:70b' },
      balanced: { providerId: 'ollama', model: 'qwen3:32b' },
      fast: { providerId: 'ollama', model: 'qwen3:8b' }
    })
    expect(modelSize('qwen3:8b')).toBe(8)
    expect(modelSize('llama3.2:1.5b')).toBe(1.5)
    expect(modelSize('gemma-2-9b-it')).toBe(9)
    expect(modelSize('mixtral:8x7b')).toBe(56)
    expect(modelSize('qwen3')).toBeUndefined()
    expect(modelSize('gpt-4o')).toBeUndefined()
  })

  it('puts the cheap level on a free local model and the most capable one on a hosted provider when they fit equally', () => {
    const hosted = provider('hosted', { defaultModel: '', models: ['big-pro', 'mid', 'tiny-mini'] })
    const free = provider('free', { defaultModel: '', models: ['big-pro', 'mid', 'tiny-mini'], baseUrl: 'http://localhost:11434/v1' })
    expect(isLocalProvider(free)).toBe(true)
    expect(isLocalProvider(hosted)).toBe(false)
    expect(isLocalProvider({ ...hosted, pricing: { '*': { inputPerMTok: 0, outputPerMTok: 0 } } })).toBe(true)
    expect(ids(recommendedTierModels([free, hosted]))).toEqual(['hosted', expect.any(String), 'free'])
  })

  it('never trades fit for spread, and a provider with no model list does not beat one that lists the level', () => {
    const lone = provider('lone', { defaultModel: '', models: ['gemini-pro'] }) // only a strong model
    const r = recommendedTierModels([shipped('claude-cli'), lone], 'lone')
    expect(r.mapping.strong?.providerId).toBe('lone')
    expect(r.mapping.balanced?.providerId).toBe('claude-cli')
    expect(ids(recommendedTierModels([shipped('claude-cli'), codex], 'codex-cli'))).toEqual(['claude-cli', 'claude-cli', 'claude-cli'])
  })

  it('lets the default win ties and the best fit win the rest', () => {
    const r = recommendedTierModels([claudeCli, ollama], 'ollama')
    expect(r.mapping.balanced).toEqual({ providerId: 'ollama', model: 'qwen3:8b' }) // both fit, the default wins
    expect(r.mapping.strong?.providerId).toBe('claude-cli') // only Claude has one
    expect(r.mapping.fast?.providerId).toBe('claude-cli')
    expect(r.providers.map((p) => p.id)).toEqual(['claude-cli', 'ollama'])
    expect(r.message).toContain('best fit')
  })

  it('ignores providers that are off, not added, or without a required key, and says so when none is left', () => {
    const none = recommendedTierModels([{ ...claudeCli, enabled: false }, { ...codex, added: false }, { ...claudeApi, hasSecret: false }], 'codex-cli')
    expect(none.mapping).toEqual({})
    expect(none.providers).toEqual([])
    expect(none.unset).toEqual([...TIERS])
    expect(none.message).toContain('No provider is ready')
    expect(everyTierOn(recommendedTierModels([{ ...codex, enabled: false }, claudeCli], 'codex-cli'), 'claude-cli')).toBe(true)
  })

  it('recognises the claude command by path', () => {
    expect(tierFit(provider('c', { kind: 'cli', command: '/usr/local/bin/claude' }), 'fast').model).toBe('haiku')
    expect(tierFit(provider('c', { kind: 'cli', command: 'codex', defaultModel: '' }), 'fast')).toEqual({ score: 2 })
  })
})

describe('providerTierModel and firstReadyProvider', () => {
  it('prefers the table row, then an exact suggestion', () => {
    const claude = provider('claude-cli', { kind: 'cli', command: 'claude', defaultModel: '' })
    expect(providerTierModel(claude, 'strong', { 'claude-cli': { strong: 'opus-x' } })).toEqual({ model: 'opus-x', from: 'provider-tier' })
    expect(providerTierModel(claude, 'fast', undefined)).toEqual({ model: 'haiku', from: 'tier-suggested' })
    expect(providerTierModel(provider('p', { models: ['p-a'], defaultModel: 'p-a' }), 'strong', undefined)).toBeUndefined()
    expect(providerTierModel(undefined, 'strong', undefined)).toBeUndefined()
  })

  it('finds the first provider a run could use', () => {
    expect(firstReadyProvider([provider('a', { enabled: false }), provider('b', { added: false }), provider('c')])?.id).toBe('c')
    expect(firstReadyProvider([])).toBeUndefined()
  })
})

const memorySecrets = (keys: Record<string, string> = {}): SecretStore =>
  ({
    has: async (id: string) => id in keys,
    get: async (id: string) => keys[id],
    set: async (id: string, v: string) => void (keys[id] = v),
    delete: async (id: string) => void delete keys[id],
    backend: () => 'os-keychain'
  }) as unknown as SecretStore

async function registry(settings: Record<string, unknown>, extra: ProviderConfig[] = []) {
  const dir = await tempDir('aif-ms-')
  const store = new ProviderStore(join(dir, 'providers.json'))
  for (const p of extra) await store.save(p)
  const settingsStore = new SettingsStore(join(dir, 'settings.json'))
  await settingsStore.set(SettingsSchema.parse(settings))
  return { registry: new ProviderRegistry(store, memorySecrets({ anthropic: 'k' }), settingsStore), settingsStore }
}

describe('ProviderRegistry.resolve with a model strategy', () => {
  it("applies the providers' tier tables from Settings, or the ones frozen on the run", async () => {
    const { registry: reg } = await registry({ defaultProviderId: 'anthropic', providerTierModels: { anthropic: { strong: 'claude-opus-5-5' } } })
    const f = factory([])
    const live = await reg.resolve({ kind: 'plan' }, f)
    expect(live).toMatchObject({ providerId: 'anthropic', model: 'claude-opus-5-5', source: { provider: 'app', model: 'provider-tier' } })
    const frozenNone = await reg.resolve({ kind: 'plan', providerTierModels: null }, f)
    expect(frozenNone).toMatchObject({ providerId: 'anthropic', source: { provider: 'app', model: 'tier-suggested' } })
    const frozen = await reg.resolve({ kind: 'plan', providerTierModels: { anthropic: { strong: 'frozen-model' } } }, f)
    expect(frozen).toMatchObject({ providerId: 'anthropic', model: 'frozen-model' })
  })

  it('lets the first usable provider run a step nothing names, with its own tier model', async () => {
    const { registry: reg } = await registry({})
    const r = await reg.resolve({ kind: 'plan' }, factory([]))
    expect(r.source?.provider).toBe('auto')
    expect(r.providerId).toBeTruthy()
  })

  it('still fails clearly for a step override that names a missing or disabled provider', async () => {
    const { registry: reg } = await registry({})
    await expect(reg.resolve({ providerId: 'ghost' }, factory([]))).rejects.toThrow(/no longer exists/)
    await expect(reg.resolve({ providerId: 'openai' }, factory([]))).rejects.toThrow(/disabled/)
    await expect(reg.resolve({}, factory([], { providerId: 'ghost' }))).rejects.toThrow(/This factory's provider/)
  })
})

describe('runs and the model strategy', () => {
  it("freezes the providers' tier tables on the run and records the resolved provider, model and source per step", async () => {
    const { registry: reg, settingsStore } = await registry({ defaultProviderId: 'anthropic', providerTierModels: { anthropic: { strong: 'claude-opus-5-5' } } })
    const runs = new RunStore(await tempDir('aif-ms-runs-'))
    const f = factory([step({ id: 'p', kind: 'plan', prompt: 'plan' }), step({ id: 'g', kind: 'generate', prompt: 'gen' })])
    const fake = scripted(() => 'ok')
    const events: RunEvent[] = []
    const manager = new RunManager({
      runs,
      getFactory: async () => f,
      // The real registry decides; only the network call is faked.
      resolveProvider: async (sel, fac) => ({ ...(await reg.resolve(sel, fac)), provider: fake }),
      appProviderTierModels: async () => (await settingsStore.get()).providerTierModels,
      buildFiles: async () => '', buildMemory: async () => '', buildDiff: async () => '', buildItem: async () => '',
      resolveOrigin: async () => { throw new Error('unused') },
      runCommand: async () => ({ exitCode: 0, output: '', timedOut: false }),
      remember: async () => 'm',
      maxRunsKept: async () => 0,
      publish: (e) => void events.push(e)
    })
    const { runId } = await manager.start({ factoryId: f.id, input: 'go' })
    const done = await manager.wait(runId)
    expect(done?.status).toBe('succeeded')
    expect(done?.providerTierModels).toEqual({ anthropic: { strong: 'claude-opus-5-5' } })
    expect(done?.stepRuns.map((s) => [s.providerId, s.model, s.modelSource?.provider, s.modelSource?.model])).toEqual([
      ['anthropic', 'claude-opus-5-5', 'app', 'provider-tier'],
      ['anthropic', 'claude-sonnet-5-5', 'app', 'tier-suggested']
    ])
    const started = events.filter((e): e is Extract<RunEvent, { type: 'step.started' }> => e.type === 'step.started')
    expect(started[0]?.step.modelSource).toMatchObject({ provider: 'app', model: 'provider-tier', tier: 'strong' })

    // Changing Settings afterwards does not change how a re-run of this run resolves.
    await settingsStore.set({ providerTierModels: { anthropic: { strong: 'claude-haiku-5-5' } } })
    const again = await manager.wait((await manager.rerun(runId)).runId)
    expect(again?.providerTierModels).toEqual({ anthropic: { strong: 'claude-opus-5-5' } })
    expect(again?.stepRuns[0]?.model).toBe('claude-opus-5-5')
  })
})

describe('import and export of a factory model strategy', () => {
  it('keeps the tier rows on export and drops entries for providers this machine lacks on import', () => {
    const f = FactorySchema.parse({
      id: 'f', name: 'F', createdAt: 1, updatedAt: 1, modelStrategy: 'by-kind',
      tierModels: { strong: { providerId: 'claude-cli', model: 'opus' }, balanced: { providerId: 'elsewhere', model: 'x' }, fast: { model: 'haiku' } }
    })
    const text = exportFactory(f)
    const imported = importFactory(text, { knownProviderIds: new Set(['claude-cli']) })
    expect(imported.modelStrategy).toBe('by-kind')
    expect(imported.tierModels).toEqual({ strong: { providerId: 'claude-cli', model: 'opus' }, fast: { model: 'haiku' } })
  })

  it('ignores a kind mapping left in an older file', () => {
    const f = FactorySchema.parse({ id: 'f', name: 'F', createdAt: 1, updatedAt: 1, kindModels: { plan: { providerId: 'x' } } })
    expect('kindModels' in f).toBe(false)
  })
})
