import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FactorySchema, SettingsSchema, StepSchema, type ProviderView, type Run, type TierModels } from '../src/shared/domain'
import {
  cleanTierModels,
  explainModelSource,
  loopEscalates,
  recommendedTierModels,
  resolveStepModel,
  type ProviderLike
} from '../src/shared/model-strategy'
import { plannedProviders } from '../src/shared/spend'
import { executeRun, type ModelSelector } from '../src/core/engine/engine'
import { RunManager } from '../src/core/engine/run-manager'
import {
  TierSuggestionRequestSchema,
  parseTierSuggestions,
  proposalToSteps,
  suggestStepTiers,
  tierPrompt,
  PLANNER_SYSTEM,
  TIER_SYSTEM
} from '../src/core/planner'
import { exportFactory, importFactory } from '../src/core/portability'
import { ProviderRegistry } from '../src/core/providers/registry'
import type { SecretStore } from '../src/core/store/secrets'
import { ProviderStore, RunStore, SettingsStore } from '../src/core/store/stores'
import { applyTierChanges, ratableSteps, setStepTier, stepModelPlan, tierChanges } from '../src/renderer/src/lib/modelStrategy'
import { changeLeafKind } from '../src/renderer/src/lib/steps'
import { factory, host, run, scripted, step } from './engine-helpers'
import { tempDir } from './helpers'

const provider = (id: string, extra: Partial<ProviderLike> = {}): ProviderLike => ({
  id, name: id.toUpperCase(), kind: 'openai-compatible', enabled: true, defaultModel: `${id}-default`, models: [], ...extra
})
const P = [provider('alpha'), provider('beta'), provider('gamma'), provider('off', { enabled: false })]
const F = { providerId: undefined, model: undefined, modelStrategy: undefined, kindModels: undefined }
const TIERS: TierModels = { strong: { providerId: 'alpha', model: 'a-big' }, balanced: { providerId: 'beta', model: 'b-mid' }, fast: { model: 'tiny' } }

describe('resolveStepModel with tiers', () => {
  it('puts the tier layers between the run override and the kind layers', () => {
    const base = {
      factory: { ...F, providerId: 'gamma', kindModels: { generate: { providerId: 'gamma', model: 'g-kind' } }, tierModels: { strong: { providerId: 'beta', model: 'b-strong' } } },
      appTierModels: TIERS,
      providers: P
    }
    // Factory tier beats app tier beats factory kind.
    expect(resolveStepModel({ ...base, step: { kind: 'generate', tier: 'strong' } })).toEqual({
      providerId: 'beta', model: 'b-strong', source: { provider: 'factory-tier', model: 'factory-tier', tier: 'strong' }
    })
    expect(resolveStepModel({ ...base, step: { kind: 'generate', tier: 'balanced' } })).toMatchObject({ providerId: 'beta', model: 'b-mid', source: { provider: 'app-tier' } })
    // A step without a tier is untouched by tier mappings.
    expect(resolveStepModel({ ...base, step: { kind: 'generate' } })).toMatchObject({ model: 'g-kind', source: { provider: 'factory-kind' } })
    // Step and run overrides still win.
    expect(resolveStepModel({ ...base, step: { kind: 'generate', tier: 'strong', providerId: 'alpha' } })).toMatchObject({ providerId: 'alpha', source: { provider: 'step' } })
    expect(resolveStepModel({ ...base, step: { kind: 'generate', tier: 'strong' }, override: { providerId: 'gamma' } })).toMatchObject({ providerId: 'gamma', source: { provider: 'run' } })
  })

  it('lets a model-only tier row change the model of the provider chosen below it', () => {
    const r = resolveStepModel({ step: { kind: 'document', tier: 'fast' }, factory: { ...F, providerId: 'gamma' }, appTierModels: TIERS, providers: P })
    expect(r).toEqual({ providerId: 'gamma', model: 'tiny', source: { provider: 'factory', model: 'app-tier', tier: 'fast' } })
    expect(explainModelSource(r.source)).toBe('factory default; model from tier mapping in Settings (fast and cheap)')
  })

  it('falls back to the kind mapping when the tier has no row, and says so', () => {
    const r = resolveStepModel({ step: { kind: 'plan', tier: 'strong' }, factory: { ...F, kindModels: { plan: { providerId: 'gamma' } } }, appTierModels: { fast: { model: 'x' } }, providers: P })
    expect(r).toMatchObject({ providerId: 'gamma', source: { provider: 'factory-kind', tier: 'strong' } })
    expect(r.source.notes?.[0]).toMatch(/No model is mapped to the most capable tier/)
  })

  it('escalates to strong, records it, and explains when there is no strong row', () => {
    const r = resolveStepModel({ step: { kind: 'refine', tier: 'balanced' }, escalate: true, factory: F, appTierModels: TIERS, providers: P })
    expect(r).toEqual({ providerId: 'alpha', model: 'a-big', source: { provider: 'app-tier', model: 'app-tier', tier: 'strong', escalated: true } })
    expect(explainModelSource(r.source)).toBe('tier mapping in Settings (most capable, escalated by the loop)')
    const none = resolveStepModel({ step: { kind: 'refine' }, escalate: true, factory: { ...F, providerId: 'beta' }, providers: P })
    expect(none).toMatchObject({ providerId: 'beta', source: { provider: 'factory', tier: 'strong', escalated: true } })
    expect(none.source.notes?.[0]).toMatch(/escalates to the most capable tier, but no model is mapped/)
  })

  it('gives an Auto step the tier its kind usually needs, after the kind mappings', () => {
    const auto = resolveStepModel({ step: { kind: 'review' }, factory: { ...F, providerId: 'gamma' }, appTierModels: TIERS, providers: P })
    expect(auto).toEqual({ providerId: 'alpha', model: 'a-big', source: { provider: 'app-tier', model: 'app-tier', tier: 'strong', tierFromKind: true } })
    expect(explainModelSource(auto.source)).toBe('tier mapping in Settings (most capable, usual for this kind)')
    // A kind mapping still wins over the fallback, and records no tier.
    const kindWins = resolveStepModel({ step: { kind: 'review' }, factory: F, appKindModels: { review: { providerId: 'gamma' } }, appTierModels: TIERS, providers: P })
    expect(kindWins).toEqual({ providerId: 'gamma', model: 'gamma-default', source: { provider: 'app-kind', model: 'provider-default' } })
    // A model-only kind row keeps its model and takes the provider from the kind's tier.
    expect(resolveStepModel({ step: { kind: 'document' }, factory: F, appKindModels: { document: { model: 'mine' } }, appTierModels: { fast: { providerId: 'beta' } }, providers: P }))
      .toMatchObject({ providerId: 'beta', model: 'mine', source: { provider: 'app-tier', model: 'app-kind', tier: 'fast', tierFromKind: true } })
    // Custom steps have no usual tier; no tier mapping and no note means the defaults, as before.
    expect(resolveStepModel({ step: { kind: 'custom' }, factory: { ...F, providerId: 'gamma' }, appTierModels: TIERS, providers: P }).source).toEqual({ provider: 'factory', model: 'provider-default' })
    expect(resolveStepModel({ step: { kind: 'plan' }, factory: { ...F, providerId: 'gamma' }, providers: P }).source).toEqual({ provider: 'factory', model: 'provider-default' })
  })

  it('reports a stale fallback tier row only when the step gets that far', () => {
    const stale = { strong: { providerId: 'off' } }
    const reached = resolveStepModel({ step: { kind: 'plan' }, factory: { ...F, providerId: 'gamma' }, appTierModels: stale, providers: P })
    expect(reached).toMatchObject({ providerId: 'gamma', source: { provider: 'factory' } })
    expect(reached.source.notes?.[0]).toMatch(/OFF, which is disabled/)
    const decidedEarlier = resolveStepModel({ step: { kind: 'plan' }, factory: { ...F, kindModels: { plan: { providerId: 'beta' } } }, appTierModels: stale, providers: P })
    expect(decidedEarlier.source.notes).toBeUndefined()
  })

  it('ignores tiers for the single strategy and for steps that do not call a model', () => {
    const single = resolveStepModel({ step: { kind: 'plan', tier: 'strong' }, factory: { ...F, providerId: 'gamma', modelStrategy: 'single' }, appTierModels: TIERS, providers: P })
    expect(single).toMatchObject({ providerId: 'gamma', source: { provider: 'factory' } })
    expect(single.source.tier).toBeUndefined()
    expect(single.source.notes?.[0]).toMatch(/Single model/)
    const command = resolveStepModel({ step: { kind: 'command', tier: 'strong' }, escalate: true, factory: { ...F, providerId: 'gamma' }, appTierModels: TIERS, providers: P })
    expect(command.source).toEqual({ provider: 'factory', model: 'provider-default' })
  })

  it('skips a tier row whose provider is gone or disabled', () => {
    const r = resolveStepModel({
      step: { kind: 'plan', tier: 'strong' }, factory: { ...F, providerId: 'gamma', tierModels: { strong: { providerId: 'ghost' } } },
      appTierModels: { strong: { providerId: 'off', model: 'm' } }, providers: P
    })
    expect(r).toMatchObject({ providerId: 'gamma', source: { provider: 'factory' } })
    expect(r.source.notes).toEqual(expect.arrayContaining([expect.stringMatching(/"ghost", which no longer exists/), expect.stringMatching(/OFF, which is disabled/)]))
  })
})

describe('tier helpers', () => {
  it('cleans blank rows and tells when a loop escalates', () => {
    expect(cleanTierModels({ strong: { providerId: ' ', model: '' }, fast: { model: ' tiny ' } })).toEqual({ fast: { model: 'tiny' } })
    expect(cleanTierModels({ balanced: {} })).toBeUndefined()
    expect(loopEscalates({ kind: 'loop', escalateAfter: 2 })).toBe(true) // 3 passes by default
    expect(loopEscalates({ kind: 'loop', escalateAfter: 3 })).toBe(false)
    expect(loopEscalates({ kind: 'loop', escalateAfter: 3, maxIterations: 5 })).toBe(true)
    expect(loopEscalates({ kind: 'generate', escalateAfter: 1 })).toBe(false)
  })

  it('recommends one row per tier from the ready providers', () => {
    const cli = provider('claude-cli', { kind: 'cli', command: 'claude' })
    expect(recommendedTierModels([cli]).mapping).toEqual({
      strong: { providerId: 'claude-cli', model: 'opus' }, balanced: { providerId: 'claude-cli', model: 'sonnet' }, fast: { providerId: 'claude-cli', model: 'haiku' }
    })
    const none = recommendedTierModels([provider('off', { enabled: false })])
    expect(none).toMatchObject({ mapping: {}, unset: ['strong', 'balanced', 'fast'] })
  })

  it('counts the strong provider of an escalating loop among the providers a run will call', () => {
    // A custom step has no usual tier, so only escalation brings in the strong provider.
    const f = { ...F, providerId: 'gamma', steps: [step({ id: 'l', prompt: '', kind: 'loop', maxIterations: 3, escalateAfter: 1, steps: [step({ id: 'r', kind: 'custom', prompt: 'r' })] })] }
    expect(plannedProviders({ factory: f, appTierModels: TIERS, providers: P }).providerIds.sort()).toEqual(['alpha', 'gamma'])
    const never = { ...f, steps: [{ ...f.steps[0]!, escalateAfter: 3 }] }
    expect(plannedProviders({ factory: never, appTierModels: TIERS, providers: P }).providerIds).toEqual(['gamma'])
  })
})

describe('schema', () => {
  it('accepts tiers and escalation, and rejects bad ones', () => {
    expect(StepSchema.parse({ id: 's', title: 'S', kind: 'plan', tier: 'strong', tierReason: 'why' })).toMatchObject({ tier: 'strong', tierReason: 'why' })
    expect(() => StepSchema.parse({ id: 's', title: 'S', kind: 'plan', tier: 'huge' })).toThrow()
    expect(() => StepSchema.parse({ id: 's', title: 'S', kind: 'plan', tierReason: 'x'.repeat(301) })).toThrow()
    expect(() => StepSchema.parse({ id: 'l', title: 'L', kind: 'loop', escalateAfter: 0 })).toThrow()
    expect(() => StepSchema.parse({ id: 'l', title: 'L', kind: 'loop', escalateAfter: 10 })).toThrow()
    // Existing files without any of it still load.
    expect(FactorySchema.parse({ id: 'f', name: 'F', createdAt: 1, updatedAt: 1 }).tierModels).toBeUndefined()
  })
})

describe('engine escalation', () => {
  it('asks for the strong tier from pass escalateAfter + 1, inside parallel groups too, and passes the frozen tier mapping', async () => {
    const selectors: { path: string; sel: ModelSelector }[] = []
    let calls = 0
    const provider = scripted(() => `pass ${++calls}`)
    const { h } = host(provider, {
      resolveProvider: async (sel) => {
        selectors.push({ path: '', sel })
        return { provider, providerId: 'fake', providerName: 'Fake', model: sel.escalate ? 'big' : 'small' }
      }
    })
    const f = factory([
      step({
        id: 'loop', prompt: '', kind: 'loop', maxIterations: 3, escalateAfter: 1,
        steps: [step({ id: 'fix', kind: 'refine', prompt: 'fix', tier: 'balanced' })]
      })
    ])
    const r: Run = { ...run(f), tierModels: { strong: { model: 'big' } } }
    await executeRun({ run: r, host: h, signal: new AbortController().signal, retryDelayMs: 1 })
    expect(r.status).toBe('succeeded')
    expect(selectors.map((s) => [s.sel.tier, s.sel.escalate ?? false])).toEqual([['balanced', false], ['balanced', true], ['balanced', true]])
    expect(selectors[0]?.sel.tierModels).toEqual({ strong: { model: 'big' } })
    expect(r.stepRuns.filter((s) => s.stepId === 'fix').map((s) => s.model)).toEqual(['small', 'big', 'big'])
  })

  it('passes null for runs that froze no tier mapping', async () => {
    const seen: ModelSelector[] = []
    const provider = scripted(() => 'ok')
    const { h } = host(provider, { resolveProvider: async (sel) => (seen.push(sel), { provider, providerId: 'fake', providerName: 'Fake' }) })
    const r = run(factory([step({ id: 'a', kind: 'plan', prompt: 'a' })]))
    await executeRun({ run: r, host: h, signal: new AbortController().signal, retryDelayMs: 1 })
    expect(seen[0]).toMatchObject({ tierModels: null })
    expect(seen[0]?.escalate).toBeUndefined()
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

async function registry(settings: Record<string, unknown>) {
  const dir = await tempDir('aif-tiers-')
  const store = new ProviderStore(join(dir, 'providers.json'))
  const settingsStore = new SettingsStore(join(dir, 'settings.json'))
  await settingsStore.set(SettingsSchema.parse(settings))
  return { registry: new ProviderRegistry(store, memorySecrets({ anthropic: 'k' }), settingsStore), settingsStore }
}

describe('ProviderRegistry and runs with a tier mapping', () => {
  it('uses Settings, or the mapping frozen on the run (null = none)', async () => {
    const { registry: reg } = await registry({ defaultProviderId: 'anthropic', tierModels: { strong: { model: 'claude-opus-5-5' } } })
    const f = factory([])
    expect(await reg.resolve({ kind: 'plan', tier: 'strong' }, f)).toMatchObject({ model: 'claude-opus-5-5', source: { model: 'app-tier', tier: 'strong' } })
    expect(await reg.resolve({ kind: 'plan', tier: 'strong', tierModels: null }, f)).toMatchObject({ model: 'claude-sonnet-5-5' })
    expect(await reg.resolve({ kind: 'plan', escalate: true, tierModels: { strong: { model: 'frozen' } } }, f)).toMatchObject({ model: 'frozen', source: { escalated: true } })
  })

  it('freezes the app tier mapping on a run and reuses it on re-run', async () => {
    const { registry: reg, settingsStore } = await registry({ defaultProviderId: 'anthropic', tierModels: { fast: { model: 'claude-haiku-5-5' } } })
    const runs = new RunStore(await tempDir('aif-tiers-runs-'))
    const f = factory([step({ id: 'd', kind: 'document', prompt: 'docs', tier: 'fast' })])
    const fake = scripted(() => 'ok')
    const manager = new RunManager({
      runs,
      getFactory: async () => f,
      resolveProvider: async (sel, fac) => ({ ...(await reg.resolve(sel, fac)), provider: fake }),
      appKindModels: async () => (await settingsStore.get()).kindModels,
      appTierModels: async () => (await settingsStore.get()).tierModels,
      buildFiles: async () => '', buildMemory: async () => '', buildDiff: async () => '', buildItem: async () => '',
      resolveOrigin: async () => { throw new Error('unused') },
      runCommand: async () => ({ exitCode: 0, output: '', timedOut: false }),
      remember: async () => 'm',
      maxRunsKept: async () => 0,
      publish: () => undefined
    })
    const done = await manager.wait((await manager.start({ factoryId: f.id, input: 'go' })).runId)
    expect(done?.tierModels).toEqual({ fast: { model: 'claude-haiku-5-5' } })
    expect(done?.stepRuns[0]).toMatchObject({ model: 'claude-haiku-5-5', modelSource: { model: 'app-tier', tier: 'fast' } })
    await settingsStore.set({ tierModels: { fast: { model: 'something-else' } } })
    const again = await manager.wait((await manager.rerun(done!.id)).runId)
    expect(again?.stepRuns[0]?.model).toBe('claude-haiku-5-5')
  })
})

describe('import and export', () => {
  it('keeps step tiers and escalation, and drops tier rows for providers this machine lacks', () => {
    const f = FactorySchema.parse({
      id: 'f', name: 'F', createdAt: 1, updatedAt: 1,
      tierModels: { strong: { providerId: 'claude-cli', model: 'opus' }, balanced: { providerId: 'elsewhere', model: 'x' }, fast: { model: 'haiku' } },
      steps: [{ id: 'l', title: 'L', kind: 'loop', escalateAfter: 1, steps: [{ id: 'r', title: 'R', kind: 'review', tier: 'strong', tierReason: 'subtle bugs' }] }]
    })
    const imported = importFactory(exportFactory(f), { knownProviderIds: new Set(['claude-cli']) })
    expect(imported.tierModels).toEqual({ strong: { providerId: 'claude-cli', model: 'opus' }, fast: { model: 'haiku' } })
    expect(imported.steps[0]).toMatchObject({ escalateAfter: 1, steps: [{ tier: 'strong', tierReason: 'subtle bugs' }] })
  })
})

describe('planner tiers', () => {
  it('tells the model how to rate, including that the step after a strong plan is balanced', () => {
    for (const system of [PLANNER_SYSTEM, TIER_SYSTEM]) expect(system).toMatch(/implements a detailed plan made by an earlier "strong" step is normally "balanced"/)
  })

  it('keeps valid tiers and short reasons from a proposal and drops bad ones without failing', () => {
    const steps = proposalToSteps([
      { title: 'Plan', prompt: 'p', kind: 'plan', tier: 'strong', why: '  Others   follow it.\n' },
      { title: 'Build', prompt: 'b', kind: 'generate', tier: 'enormous', why: 'ignored' },
      { title: 'Docs', prompt: 'd', kind: 'document', tier: 'fast', why: 'x'.repeat(500) },
      { title: 'Plain', prompt: 'q', why: 'no tier, so no reason' }
    ])
    expect(steps[0]).toMatchObject({ tier: 'strong', tierReason: 'Others follow it.' })
    expect(steps[1]?.tier).toBeUndefined()
    expect(steps[1]?.tierReason).toBeUndefined()
    expect(steps[2]?.tierReason).toHaveLength(300)
    expect(steps[3]?.tierReason).toBeUndefined()
  })

  it('validates what the UI sends and rates only model steps, with raw prompts', () => {
    expect(TierSuggestionRequestSchema.safeParse({ steps: [] }).success).toBe(false)
    expect(TierSuggestionRequestSchema.safeParse({ steps: [{ id: 'a', title: 't', kind: 'nope', prompt: '' }] }).success).toBe(false)
    const request = TierSuggestionRequestSchema.parse({
      description: 'Ship features',
      steps: [
        { id: 'p', title: 'Plan', kind: 'plan', prompt: 'Plan {{input}} with {{files}}' },
        { id: 'c', title: 'Run tests', kind: 'command', prompt: '' },
        { id: 'g', title: 'Build', kind: 'generate', prompt: 'y'.repeat(5000) }
      ]
    })
    const { prompt, ids } = tierPrompt(request)
    expect([...ids]).toEqual(['p', 'g'])
    expect(prompt).toContain('Workflow purpose:\nShip features')
    expect(prompt).toContain('Plan {{input}} with {{files}}') // never rendered
    expect(prompt).not.toContain('Run tests')
    expect(prompt).toContain('[… prompt shortened]')
  })

  it('keeps only ratings for ids that were asked about, once each', () => {
    const asked = new Set(['a', 'b'])
    expect(
      parseTierSuggestions(
        [
          { id: 'a', tier: 'fast', why: 'easy' },
          { id: 'a', tier: 'strong', why: 'dup' },
          { id: 'zzz', tier: 'strong' },
          { id: 'b', tier: 'mega' },
          'junk',
          { id: 7, tier: 'fast' }
        ],
        asked
      )
    ).toEqual([{ id: 'a', tier: 'fast', why: 'easy' }])
    expect(() => parseTierSuggestions({ not: 'a list' }, asked)).toThrow(/unexpected shape/)
  })

  it('asks the provider once and parses its answer', async () => {
    const fake = scripted(() => 'Here:\n```json\n[{"id":"p","tier":"strong","why":"plan"},{"id":"g","tier":"balanced","why":"follows it"}]\n```')
    const request = TierSuggestionRequestSchema.parse({ steps: [{ id: 'p', title: 'Plan', kind: 'plan', prompt: 'p' }, { id: 'g', title: 'Build', kind: 'generate', prompt: 'g' }] })
    expect(await suggestStepTiers(fake, request, 'm', new AbortController().signal)).toEqual([
      { id: 'p', tier: 'strong', why: 'plan' }, { id: 'g', tier: 'balanced', why: 'follows it' }
    ])
    expect(fake.requests).toHaveLength(1)
    expect(fake.requests[0]).toMatchObject({ system: TIER_SYSTEM, model: 'm' })
    const commandsOnly = TierSuggestionRequestSchema.parse({ steps: [{ id: 'c', title: 'C', kind: 'command', prompt: '' }] })
    await expect(suggestStepTiers(fake, commandsOnly, undefined, new AbortController().signal)).rejects.toThrow(/no model steps/)
  })
})

describe('renderer tier helpers', () => {
  const view = (p: ProviderLike): ProviderView => ({ ...(p as ProviderView), hasSecret: true })
  const providers = P.map(view)

  it('shows each step tier and what an escalating loop uses for its later passes', () => {
    const f = factory(
      [
        step({ id: 'p', kind: 'plan', prompt: 'p', tier: 'strong', tierReason: 'Others follow it.' }),
        step({ id: 'l', prompt: '', kind: 'loop', title: 'Fix loop', escalateAfter: 1, steps: [step({ id: 'r', kind: 'refine', prompt: 'r' })] })
      ],
      { providerId: 'gamma' }
    )
    const rows = stepModelPlan({ factory: f, appKindModels: undefined, appTierModels: TIERS, defaultProviderId: undefined, providers })
    expect(rows[0]).toMatchObject({ tier: 'strong', tierReason: 'Others follow it.', kindTier: 'strong', label: 'ALPHA · a-big' })
    // "Auto" refine: no kind mapping, so the balanced tier its kind usually needs picks the model.
    expect(rows[1]).toMatchObject({ parent: 'Fix loop', label: 'BETA · b-mid', kindTier: 'balanced', escalation: { after: 1, label: 'ALPHA · a-big' } })
    expect(rows[1]?.reason).toBe('tier mapping in Settings (balanced, usual for this kind)')
    expect(rows[1]?.escalation?.reason).toMatch(/escalated by the loop/)
  })

  it('sets, clears and applies tiers by id, inside loops too', () => {
    const steps = [step({ id: 'a', kind: 'plan', prompt: 'a' }), step({ id: 'l', prompt: '', kind: 'loop', steps: [step({ id: 'b', kind: 'review', prompt: 'b', tier: 'fast' })] })]
    const set = setStepTier(steps, 'b', 'strong', ' hard ')
    expect(set[1]?.steps?.[0]).toMatchObject({ tier: 'strong', tierReason: 'hard' })
    expect(setStepTier(set, 'b', undefined)[1]?.steps?.[0]).not.toHaveProperty('tier')
    expect(ratableSteps(steps).map((s) => s.id)).toEqual(['a', 'b'])
    const changes = tierChanges(steps, [{ id: 'a', tier: 'strong', why: 'plan' }, { id: 'b', tier: 'fast', why: 'same' }, { id: 'ghost', tier: 'fast', why: '' }])
    expect(changes).toEqual([{ id: 'a', title: 'a', to: 'strong', why: 'plan' }])
    expect(applyTierChanges(steps, changes)[0]).toMatchObject({ tier: 'strong', tierReason: 'plan' })
  })

  it('drops the tier when a step stops calling a model', () => {
    const s = step({ id: 'a', kind: 'generate', prompt: 'a', tier: 'strong', tierReason: 'r' })
    expect(changeLeafKind(s, 'command')).not.toHaveProperty('tier')
    expect(changeLeafKind(s, 'review')).toMatchObject({ tier: 'strong' })
  })
})
