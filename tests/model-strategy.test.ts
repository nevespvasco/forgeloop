import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FactorySchema, SettingsSchema, type KindModels, type ProviderConfig, type RunEvent } from '../src/shared/domain'
import {
  cleanKindModels,
  explainModelSource,
  recommendedKindModels,
  resolveStepModel,
  tierModel,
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

describe('recommendedKindModels', () => {
  const presets = PRESET_PROVIDERS.map((p) => ({ ...p, hasSecret: false }))

  it('maps tiers onto the Claude CLI with aliases', () => {
    const r = recommendedKindModels(presets)
    expect(r.provider).toEqual({ id: 'claude-cli', name: 'Claude CLI' })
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

  it('uses full ids on the API, preferring the app default provider when it fits', () => {
    const withKey = presets.map((p) => (p.id === 'anthropic' ? { ...p, hasSecret: true } : p))
    const r = recommendedKindModels(withKey, 'anthropic')
    expect(r.mapping.plan).toEqual({ providerId: 'anthropic', model: 'claude-opus-5-5' })
    expect(r.mapping.generate).toEqual({ providerId: 'anthropic', model: 'claude-sonnet-5-5' })
    expect(r.mapping.document).toEqual({ providerId: 'anthropic', model: 'claude-haiku-5-5' })
    expect(tierModel({ ...presets[0]!, models: [] }, 'strong')).toBe('claude-opus-5-5')
  })

  it('skips an API provider without a key and leaves everything unset when no Claude provider is enabled', () => {
    const noCli = presets.map((p) => (p.id === 'claude-cli' ? { ...p, enabled: false } : p))
    const r = recommendedKindModels(noCli)
    expect(r.mapping).toEqual({})
    expect(r.provider).toBeUndefined()
    expect(r.unset).toEqual(['plan', 'generate', 'review', 'refine', 'test', 'document'])
    expect(r.message).toContain('needs a Claude provider')
  })

  it('recognises the claude command by path', () => {
    expect(tierModel(provider('c', { kind: 'cli', command: '/usr/local/bin/claude' }), 'fast')).toBe('haiku')
    expect(tierModel(provider('c', { kind: 'cli', command: 'codex' }), 'fast')).toBeUndefined()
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
      dailyBudgetUsd: async () => undefined,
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
