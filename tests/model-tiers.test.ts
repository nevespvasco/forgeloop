import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FactorySchema, SettingsSchema, StepSchema, type ProviderTierModels, type ProviderView, type Run } from '../src/shared/domain'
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
const F = { providerId: undefined, model: undefined, modelStrategy: undefined, tierModels: undefined }
/** Each provider's own table: alpha is strong, beta balanced, gamma fast. */
const TABLES: ProviderTierModels = { alpha: { strong: 'a-big', balanced: 'a-mid', fast: 'a-tiny' }, beta: { strong: 'b-big', balanced: 'b-mid' }, gamma: { fast: 'tiny' } }

describe('resolveStepModel with tiers', () => {
  it("takes the tier's model from the chosen provider's table, and the factory's tier row beats it", () => {
    const base = { factory: { ...F, providerId: 'alpha' }, providerTierModels: TABLES, providers: P }
    expect(resolveStepModel({ ...base, step: { kind: 'generate', tier: 'strong' } })).toEqual({
      providerId: 'alpha', model: 'a-big', source: { provider: 'factory', model: 'provider-tier', tier: 'strong' }
    })
    expect(resolveStepModel({ ...base, step: { kind: 'generate', tier: 'fast' } })).toMatchObject({ model: 'a-tiny', source: { tier: 'fast' } })
    expect(resolveStepModel({ ...base, factory: { ...base.factory, tierModels: { strong: { providerId: 'beta', model: 'b-strong' } } }, step: { kind: 'generate', tier: 'strong' } })).toEqual({
      providerId: 'beta', model: 'b-strong', source: { provider: 'factory-tier', model: 'factory-tier', tier: 'strong' }
    })
    // A tier row that names only a provider takes that provider's table.
    expect(resolveStepModel({ ...base, factory: { ...base.factory, tierModels: { strong: { providerId: 'beta' } } }, step: { kind: 'generate', tier: 'strong' } })).toMatchObject({ providerId: 'beta', model: 'b-big', source: { provider: 'factory-tier', model: 'provider-tier' } })
    // Step and run overrides still win; a provider-only override uses its model for the tier.
    expect(resolveStepModel({ ...base, step: { kind: 'generate', tier: 'strong', providerId: 'beta' } })).toMatchObject({ providerId: 'beta', model: 'b-big', source: { provider: 'step', model: 'provider-tier' } })
    expect(resolveStepModel({ ...base, step: { kind: 'generate', tier: 'strong' }, override: { providerId: 'gamma' } })).toMatchObject({ providerId: 'gamma', source: { provider: 'run' } })
  })

  it('explains where the model came from, with the tier', () => {
    const r = resolveStepModel({ step: { kind: 'document', tier: 'fast' }, factory: { ...F, providerId: 'gamma' }, providerTierModels: TABLES, providers: P })
    expect(r).toEqual({ providerId: 'gamma', model: 'tiny', source: { provider: 'factory', model: 'provider-tier', tier: 'fast' } })
    expect(explainModelSource(r.source)).toBe("factory default; model from the provider's model for this tier (Settings → Models) (fast and cheap)")
  })

  it('escalates to strong, records it, and explains when the provider has no strong model', () => {
    const r = resolveStepModel({ step: { kind: 'refine', tier: 'balanced' }, escalate: true, factory: { ...F, providerId: 'alpha' }, providerTierModels: TABLES, providers: P })
    expect(r).toEqual({ providerId: 'alpha', model: 'a-big', source: { provider: 'factory', model: 'provider-tier', tier: 'strong', escalated: true } })
    expect(explainModelSource(r.source)).toContain('escalated by the loop')
    const none = resolveStepModel({ step: { kind: 'refine' }, escalate: true, factory: { ...F, providerId: 'gamma' }, providerTierModels: TABLES, providers: P })
    expect(none).toMatchObject({ providerId: 'gamma', model: 'gamma-default', source: { tier: 'strong', escalated: true } })
    expect(none.source.notes?.[0]).toMatch(/No model is set for the most capable tier of GAMMA/)
  })

  it('gives an Auto step the tier its kind usually needs, and records that', () => {
    const auto = resolveStepModel({ step: { kind: 'review' }, factory: { ...F, providerId: 'alpha' }, providerTierModels: TABLES, providers: P })
    expect(auto).toEqual({ providerId: 'alpha', model: 'a-big', source: { provider: 'factory', model: 'provider-tier', tier: 'strong', tierFromKind: true } })
    expect(explainModelSource(auto.source)).toContain('usual for this kind')
    // A custom step is balanced now, like the Balanced preset.
    expect(resolveStepModel({ step: { kind: 'custom' }, factory: { ...F, providerId: 'alpha' }, providerTierModels: TABLES, providers: P })).toMatchObject({ model: 'a-mid', source: { tier: 'balanced', tierFromKind: true } })
  })

  it('ignores tiers for the single strategy and for steps that do not call a model', () => {
    const single = resolveStepModel({ step: { kind: 'plan', tier: 'strong' }, factory: { ...F, providerId: 'gamma', modelStrategy: 'single' }, providerTierModels: TABLES, providers: P })
    expect(single).toMatchObject({ providerId: 'gamma', model: 'gamma-default', source: { provider: 'factory' } })
    expect(single.source.tier).toBeUndefined()
    expect(single.source.notes?.[0]).toMatch(/Single model/)
    const command = resolveStepModel({ step: { kind: 'command', tier: 'strong' }, escalate: true, factory: { ...F, providerId: 'gamma' }, providerTierModels: TABLES, providers: P })
    expect(command.source).toEqual({ provider: 'factory', model: 'provider-default' })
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
      const f = { ...F, providerId: 'gamma', tierModels: { strong: { providerId: 'alpha' } }, steps: [step({ id: 'l', prompt: '', kind: 'loop', maxIterations: 3, escalateAfter: 1, steps: [step({ id: 'r', kind: 'document', prompt: 'r' })] })] }
    expect(plannedProviders({ factory: f, providers: P }).providerIds.sort()).toEqual(['alpha', 'gamma'])
    const never = { ...f, steps: [{ ...f.steps[0]!, escalateAfter: 3 }] }
    expect(plannedProviders({ factory: never, providers: P }).providerIds).toEqual(['gamma'])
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
  it('asks for the strong tier from pass escalateAfter + 1, inside parallel groups too, and passes the frozen tier tables', async () => {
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
    const r: Run = { ...run(f), providerTierModels: { fake: { strong: 'big' } } }
    await executeRun({ run: r, host: h, signal: new AbortController().signal, retryDelayMs: 1 })
    expect(r.status).toBe('succeeded')
    expect(selectors.map((s) => [s.sel.tier, s.sel.escalate ?? false])).toEqual([['balanced', false], ['balanced', true], ['balanced', true]])
    expect(selectors[0]?.sel.providerTierModels).toEqual({ fake: { strong: 'big' } })
    expect(r.stepRuns.filter((s) => s.stepId === 'fix').map((s) => s.model)).toEqual(['small', 'big', 'big'])
  })

  it('passes null for runs that froze no tier tables', async () => {
    const seen: ModelSelector[] = []
    const provider = scripted(() => 'ok')
    const { h } = host(provider, { resolveProvider: async (sel) => (seen.push(sel), { provider, providerId: 'fake', providerName: 'Fake' }) })
    const r = run(factory([step({ id: 'a', kind: 'plan', prompt: 'a' })]))
    await executeRun({ run: r, host: h, signal: new AbortController().signal, retryDelayMs: 1 })
    expect(seen[0]).toMatchObject({ providerTierModels: null })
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

describe('ProviderRegistry and runs with tier tables', () => {
  it('uses Settings, or the tables frozen on the run (null = none)', async () => {
    const { registry: reg } = await registry({ defaultProviderId: 'anthropic', providerTierModels: { anthropic: { strong: 'claude-opus-5-5' } } })
    const f = factory([])
    expect(await reg.resolve({ kind: 'plan', tier: 'strong' }, f)).toMatchObject({ model: 'claude-opus-5-5', source: { model: 'provider-tier', tier: 'strong' } })
    expect(await reg.resolve({ kind: 'plan', tier: 'balanced', providerTierModels: null }, f)).toMatchObject({ model: 'claude-sonnet-5-5', source: { model: 'tier-suggested' } })
    expect(await reg.resolve({ kind: 'plan', escalate: true, providerTierModels: { anthropic: { strong: 'frozen' } } }, f)).toMatchObject({ model: 'frozen', source: { escalated: true } })
  })

  it('freezes the tier tables on a run and reuses them on re-run', async () => {
    const { registry: reg, settingsStore } = await registry({ defaultProviderId: 'anthropic', providerTierModels: { anthropic: { fast: 'claude-haiku-5-5' } } })
    const runs = new RunStore(await tempDir('aif-tiers-runs-'))
    const f = factory([step({ id: 'd', kind: 'document', prompt: 'docs', tier: 'fast' })])
    const fake = scripted(() => 'ok')
    const manager = new RunManager({
      runs,
      getFactory: async () => f,
      resolveProvider: async (sel, fac) => ({ ...(await reg.resolve(sel, fac)), provider: fake }),
      appProviderTierModels: async () => (await settingsStore.get()).providerTierModels,
      buildFiles: async () => '', buildMemory: async () => '', buildDiff: async () => '', buildItem: async () => '',
      resolveOrigin: async () => { throw new Error('unused') },
      runCommand: async () => ({ exitCode: 0, output: '', timedOut: false }),
      remember: async () => 'm',
      maxRunsKept: async () => 0,
      publish: () => undefined
    })
    const done = await manager.wait((await manager.start({ factoryId: f.id, input: 'go' })).runId)
    expect(done?.providerTierModels).toEqual({ anthropic: { fast: 'claude-haiku-5-5' } })
    expect(done?.stepRuns[0]).toMatchObject({ model: 'claude-haiku-5-5', modelSource: { model: 'provider-tier', tier: 'fast' } })
    await settingsStore.set({ providerTierModels: { anthropic: { fast: 'something-else' } } })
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
    const rows = stepModelPlan({ factory: f, providerTierModels: { gamma: { strong: 'g-big', balanced: 'g-mid' } }, defaultProviderId: undefined, providers })
    expect(rows[0]).toMatchObject({ tier: 'strong', tierReason: 'Others follow it.', kindTier: 'strong', label: 'GAMMA · g-big' })
    // "Auto" refine: the balanced tier its kind usually needs picks the model.
    expect(rows[1]).toMatchObject({ parent: 'Fix loop', label: 'GAMMA · g-mid', kindTier: 'balanced', escalation: { after: 1, label: 'GAMMA · g-big' } })
    expect(rows[1]?.reason).toBe("factory default; model from the provider's model for this tier (Settings → Models) (balanced, usual for this kind)")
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
