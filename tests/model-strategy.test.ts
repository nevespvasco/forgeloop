import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FactorySchema, SettingsSchema, type KindModels, type ProviderConfig, type RunEvent } from '../src/shared/domain'
import {
  cleanKindModels,
  explainModelSource,
  recommendedKindModels,
  resolveStepModel,
  modelTier,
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
const F = { providerId: undefined, model: undefined, modelStrategy: undefined, kindModels: undefined }

describe('resolveStepModel', () => {
  it('uses the step override first, with the provider default model when the step names no model', () => {
    const r = resolveStepModel({
      step: { kind: 'plan', providerId: 'beta' },
      override: { providerId: 'gamma', model: 'g' },
      factory: { ...F, providerId: 'alpha', model: 'a', kindModels: { plan: { providerId: 'gamma', model: 'gk' } } },
      providers: P
    })
    expect(r).toEqual({ providerId: 'beta', model: 'beta-default', source: { provider: 'step', model: 'provider-default' } })
  })

  it('walks step > run > factory kind > app kind > factory default > app default', () => {
    const base = {
      factory: { ...F, providerId: 'alpha', model: 'a-model', kindModels: { plan: { providerId: 'beta', model: 'b-model' } } },
      appKindModels: { plan: { providerId: 'gamma', model: 'g-model' }, review: { providerId: 'gamma', model: 'g-review' } } satisfies KindModels,
      defaultProviderId: 'gamma',
      providers: P
    }
    expect(resolveStepModel({ ...base, step: { kind: 'plan' }, override: { providerId: 'alpha', model: 'run' } })).toMatchObject({ providerId: 'alpha', model: 'run', source: { provider: 'run', model: 'run' } })
    expect(resolveStepModel({ ...base, step: { kind: 'plan' } })).toMatchObject({ providerId: 'beta', model: 'b-model', source: { provider: 'factory-kind' } })
    expect(resolveStepModel({ ...base, step: { kind: 'review' } })).toMatchObject({ providerId: 'gamma', model: 'g-review', source: { provider: 'app-kind' } })
    expect(resolveStepModel({ ...base, step: { kind: 'generate' } })).toMatchObject({ providerId: 'alpha', model: 'a-model', source: { provider: 'factory', model: 'factory' } })
    expect(resolveStepModel({ ...base, factory: F, appKindModels: undefined, step: { kind: 'generate' } })).toMatchObject({ providerId: 'gamma', model: 'gamma-default', source: { provider: 'app', model: 'provider-default' } })
    expect(resolveStepModel({ ...base, factory: F, appKindModels: undefined, defaultProviderId: 'off', step: { kind: 'generate' } })).toEqual({ source: { provider: 'auto', model: 'provider-default' } })
  })

  it('lets a model-only layer change the model of the provider chosen below it', () => {
    const r = resolveStepModel({ step: { kind: 'document' }, factory: { ...F, providerId: 'alpha', model: 'a', kindModels: { document: { model: 'small' } } }, providers: P })
    expect(r).toEqual({ providerId: 'alpha', model: 'small', source: { provider: 'factory', model: 'factory-kind' } })
    expect(explainModelSource(r.source)).toBe("factory default; model from this factory's kind mapping")
    const stepModel = resolveStepModel({ step: { kind: 'plan', model: 'mine' }, factory: { ...F, kindModels: { plan: { providerId: 'beta', model: 'b' } } }, providers: P })
    expect(stepModel).toMatchObject({ providerId: 'beta', model: 'mine', source: { provider: 'factory-kind', model: 'step' } })
  })

  it('ignores kind mappings for the single strategy and for non-model steps', () => {
    const kindModels: KindModels = { plan: { providerId: 'beta' }, custom: { providerId: 'beta' } }
    expect(resolveStepModel({ step: { kind: 'plan' }, factory: { ...F, providerId: 'alpha', modelStrategy: 'single', kindModels }, appKindModels: kindModels, providers: P }).providerId).toBe('alpha')
    expect(resolveStepModel({ step: { kind: 'command' }, factory: { ...F, providerId: 'alpha', kindModels }, providers: P }).providerId).toBe('alpha')
    expect(resolveStepModel({ factory: { ...F, providerId: 'alpha', kindModels }, providers: P }).providerId).toBe('alpha')
    expect(resolveStepModel({ step: { kind: 'custom' }, factory: { ...F, providerId: 'alpha', kindModels }, providers: P }).providerId).toBe('beta')
  })

  it('skips a kind mapping whose provider is gone or disabled, and says so', () => {
    const r = resolveStepModel({
      step: { kind: 'plan' },
      factory: { ...F, providerId: 'alpha', kindModels: { plan: { providerId: 'ghost', model: 'x' } } },
      appKindModels: { plan: { providerId: 'off', model: 'y' } },
      providers: P
    })
    expect(r.providerId).toBe('alpha')
    expect(r.model).toBe('alpha-default')
    expect(r.source.notes).toHaveLength(2)
    expect(r.source.notes?.[0]).toContain('no longer exists')
    expect(r.source.notes?.[1]).toContain('disabled')
  })

  it('keeps a missing step or factory provider for the caller to report', () => {
    expect(resolveStepModel({ step: { providerId: 'ghost' }, factory: F, providers: P }).providerId).toBe('ghost')
    expect(resolveStepModel({ factory: { ...F, providerId: 'ghost' }, providers: P }).source.provider).toBe('factory')
  })

  it('treats blank strings as unset', () => {
    const r = resolveStepModel({ step: { kind: 'plan', providerId: ' ', model: '' }, factory: { ...F, providerId: 'alpha', kindModels: { plan: { model: '  ' } } }, providers: P })
    expect(r).toMatchObject({ providerId: 'alpha', source: { provider: 'factory', model: 'provider-default' } })
  })
})

describe('cleanKindModels', () => {
  it('drops blanks and empty entries', () => {
    expect(cleanKindModels({ plan: { providerId: ' a ', model: '' }, review: {}, document: { model: 'h' } })).toEqual({ plan: { providerId: 'a' }, document: { model: 'h' } })
    expect(cleanKindModels({ review: { model: ' ' } })).toBeUndefined()
    expect(cleanKindModels(undefined)).toBeUndefined()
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

describe('recommendedKindModels', () => {
  const claudeCli = provider('claude-cli', { kind: 'cli', command: 'claude', defaultModel: '' })
  const claudeApi = provider('anthropic', { kind: 'anthropic-api', models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'], requiresKey: true, hasSecret: true })
  const codex = provider('codex-cli', { kind: 'cli', command: 'codex', defaultModel: '' })
  const gemini = provider('gemini-cli', { kind: 'cli', command: 'gemini', defaultModel: '', models: ['gemini-3-pro', 'gemini-3-flash', 'gemini-3-flash-lite'] })
  const ollama = provider('ollama', { defaultModel: '', models: ['qwen3:8b'], requiresKey: false })
  const KINDS = ['plan', 'generate', 'review', 'refine', 'test', 'document'] as const
  const everyRoleOn = (r: ReturnType<typeof recommendedKindModels>, id: string): boolean => KINDS.every((k) => r.mapping[k]?.providerId === id)

  it('maps the tiers onto the Claude CLI with aliases when it is the only provider', () => {
    const r = recommendedKindModels([claudeCli])
    expect(r.providers).toEqual([{ id: 'claude-cli', name: 'CLAUDE-CLI' }])
    expect(r.mapping).toEqual({
      plan: { providerId: 'claude-cli', model: 'opus' },
      review: { providerId: 'claude-cli', model: 'opus' },
      generate: { providerId: 'claude-cli', model: 'sonnet' },
      refine: { providerId: 'claude-cli', model: 'sonnet' },
      test: { providerId: 'claude-cli', model: 'sonnet' },
      document: { providerId: 'claude-cli', model: 'haiku' }
    })
    expect(r.mapping.custom).toBeUndefined()
    expect(r.unset).toEqual([])
  })

  it('uses full ids on the Claude API, and skips it without a key', () => {
    const r = recommendedKindModels([claudeApi])
    expect(r.mapping.plan).toEqual({ providerId: 'anthropic', model: 'claude-opus-5-5' })
    expect(r.mapping.generate).toEqual({ providerId: 'anthropic', model: 'claude-sonnet-5-5' })
    expect(r.mapping.document).toEqual({ providerId: 'anthropic', model: 'claude-haiku-5-5' })
    expect(tierFit({ ...claudeApi, models: [] }, 'strong').model).toBe('claude-opus-5-5')
    expect(recommendedKindModels([{ ...claudeApi, hasSecret: false }]).mapping).toEqual({})
  })

  it('gives every kind to a lone provider that is not Claude, using its own default model when it lists none', () => {
    const r = recommendedKindModels([codex])
    expect(everyRoleOn(r, 'codex-cli')).toBe(true)
    expect(r.mapping.plan).toEqual({ providerId: 'codex-cli' })
    expect(r.providers).toHaveLength(1)
    expect(everyRoleOn(recommendedKindModels([ollama]), 'ollama')).toBe(true)
    expect(recommendedKindModels([ollama]).mapping.document).toEqual({ providerId: 'ollama', model: 'qwen3:8b' })
  })

  it('maps each shipped Codex, Gemini and OpenAI list onto the three tiers', () => {
    const shipped = (id: string): ProviderLike => ({ ...PRESET_PROVIDERS.find((p) => p.id === id)!, added: true, enabled: true, hasSecret: true })
    const pick = (id: string) => recommendedKindModels([shipped(id)]).mapping
    expect(pick('codex-cli')).toMatchObject({ plan: { model: 'gpt-6.2-astra' }, review: { model: 'gpt-6.2-astra' }, generate: { model: 'gpt-6.2-sol' }, document: { model: 'gpt-6.1-terra' } })
    expect(pick('openai')).toMatchObject({ plan: { model: 'gpt-6.2-astra' }, generate: { model: 'gpt-6.2-sol' }, document: { model: 'gpt-6.1-terra' } })
    expect(pick('gemini-cli')).toMatchObject({ plan: { model: 'gemini-3.1-pro-preview' }, generate: { model: 'gemini-3.8-flash' }, document: { model: 'gemini-3.5-flash-lite' } })
  })

  it('picks the model of the right tier from a provider that lists several', () => {
    const r = recommendedKindModels([gemini])
    expect(r.mapping.plan).toEqual({ providerId: 'gemini-cli', model: 'gemini-3-pro' })
    expect(r.mapping.generate).toEqual({ providerId: 'gemini-cli', model: 'gemini-3-flash' })
    expect(r.mapping.document).toEqual({ providerId: 'gemini-cli', model: 'gemini-3-flash-lite' })
  })

  it('does not fall back to the Claude CLI when another ready provider is the default', () => {
    const r = recommendedKindModels([claudeCli, codex], 'codex-cli')
    expect(everyRoleOn(r, 'codex-cli')).toBe(true)
    expect(everyRoleOn(recommendedKindModels([claudeCli, codex], 'claude-cli'), 'claude-cli')).toBe(true)
  })

  it('lets the default win ties and the best fit win the rest', () => {
    const r = recommendedKindModels([claudeCli, ollama], 'ollama')
    expect(r.mapping.generate).toEqual({ providerId: 'ollama', model: 'qwen3:8b' }) // balanced: both fit, the default wins
    expect(r.mapping.plan?.providerId).toBe('claude-cli') // strong: only Claude has one
    expect(r.mapping.document?.providerId).toBe('claude-cli')
    expect(r.providers.map((p) => p.id)).toEqual(['claude-cli', 'ollama'])
    expect(r.message).toContain('best fit')
  })

  it('ignores providers that are off, not added, or without a required key, and says so when none is left', () => {
    const none = recommendedKindModels([{ ...claudeCli, enabled: false }, { ...codex, added: false }, { ...claudeApi, hasSecret: false }], 'codex-cli')
    expect(none.mapping).toEqual({})
    expect(none.providers).toEqual([])
    expect(none.unset).toEqual([...KINDS])
    expect(none.message).toContain('No provider is ready')
    expect(everyRoleOn(recommendedKindModels([{ ...codex, enabled: false }, claudeCli], 'codex-cli'), 'claude-cli')).toBe(true)
  })

  it('recognises the claude command by path', () => {
    expect(tierFit(provider('c', { kind: 'cli', command: '/usr/local/bin/claude' }), 'fast').model).toBe('haiku')
    expect(tierFit(provider('c', { kind: 'cli', command: 'codex', defaultModel: '' }), 'fast')).toEqual({ score: 3 })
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
  it('applies the app mapping from Settings, or the one frozen on the run', async () => {
    const { registry: reg } = await registry({ defaultProviderId: 'anthropic', kindModels: { plan: { providerId: 'claude-cli', model: 'opus' } } })
    const f = factory([])
    const live = await reg.resolve({ kind: 'plan' }, f)
    expect(live).toMatchObject({ providerId: 'claude-cli', model: 'opus', source: { provider: 'app-kind', model: 'app-kind' } })
    const frozenNone = await reg.resolve({ kind: 'plan', kindModels: null }, f)
    expect(frozenNone).toMatchObject({ providerId: 'anthropic', model: 'claude-sonnet-5-5', source: { provider: 'app' } })
    const frozen = await reg.resolve({ kind: 'plan', kindModels: { plan: { providerId: 'anthropic', model: 'claude-opus-5-5' } } }, f)
    expect(frozen).toMatchObject({ providerId: 'anthropic', model: 'claude-opus-5-5' })
  })

  it('still fails clearly for a step override that names a missing or disabled provider', async () => {
    const { registry: reg } = await registry({})
    await expect(reg.resolve({ providerId: 'ghost' }, factory([]))).rejects.toThrow(/no longer exists/)
    await expect(reg.resolve({ providerId: 'openai' }, factory([]))).rejects.toThrow(/disabled/)
    await expect(reg.resolve({}, factory([], { providerId: 'ghost' }))).rejects.toThrow(/This factory's provider/)
  })
})

describe('runs and the model strategy', () => {
  it('freezes the app mapping on the run and records the resolved provider, model and source per step', async () => {
    const { registry: reg, settingsStore } = await registry({ defaultProviderId: 'anthropic', kindModels: { plan: { model: 'claude-opus-5-5' } } })
    const runs = new RunStore(await tempDir('aif-ms-runs-'))
    const f = factory([step({ id: 'p', kind: 'plan', prompt: 'plan' }), step({ id: 'g', kind: 'generate', prompt: 'gen' })])
    const fake = scripted(() => 'ok')
    const events: RunEvent[] = []
    const manager = new RunManager({
      runs,
      getFactory: async () => f,
      // The real registry decides; only the network call is faked.
      resolveProvider: async (sel, fac) => ({ ...(await reg.resolve(sel, fac)), provider: fake }),
      appKindModels: async () => (await settingsStore.get()).kindModels,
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
    expect(done?.kindModels).toEqual({ plan: { model: 'claude-opus-5-5' } })
    expect(done?.stepRuns.map((s) => [s.providerId, s.model, s.modelSource?.provider, s.modelSource?.model])).toEqual([
      ['anthropic', 'claude-opus-5-5', 'app', 'app-kind'],
      ['anthropic', 'claude-sonnet-5-5', 'app', 'provider-default']
    ])
    const started = events.filter((e): e is Extract<RunEvent, { type: 'step.started' }> => e.type === 'step.started')
    expect(started[0]?.step.modelSource).toEqual({ provider: 'app', model: 'app-kind' })

    // Changing Settings afterwards does not change how a re-run of this run resolves.
    await settingsStore.set({ kindModels: { plan: { model: 'claude-haiku-5-5' } } })
    const again = await manager.wait((await manager.rerun(runId)).runId)
    expect(again?.kindModels).toEqual({ plan: { model: 'claude-opus-5-5' } })
    expect(again?.stepRuns[0]?.model).toBe('claude-opus-5-5')
  })
})

describe('import and export of a factory model strategy', () => {
  it('keeps the mapping on export and drops entries for providers this machine lacks on import', () => {
    const f = FactorySchema.parse({
      id: 'f', name: 'F', createdAt: 1, updatedAt: 1, modelStrategy: 'by-kind',
      kindModels: { plan: { providerId: 'claude-cli', model: 'opus' }, review: { providerId: 'elsewhere', model: 'x' }, document: { model: 'haiku' } }
    })
    const text = exportFactory(f)
    const imported = importFactory(text, { knownProviderIds: new Set(['claude-cli']) })
    expect(imported.modelStrategy).toBe('by-kind')
    expect(imported.kindModels).toEqual({ plan: { providerId: 'claude-cli', model: 'opus' }, document: { model: 'haiku' } })
  })
})
