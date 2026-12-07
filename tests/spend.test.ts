import { describe, expect, it } from 'vitest'
import type { Factory, ProviderConfig, Run, StepRun } from '../src/shared/domain'
import { cappedNote, ceilingProblem, checkDailyLimits, effectiveRunBudget, estimateNextRun, globalCeilings, plannedProviders, runDailyLimits, runLimitExceeded, spendReport, tallyRun, type SpendReport } from '../src/shared/spend'
import type { ProviderLike } from '../src/shared/model-strategy'
import { fakeModel, harness, type Harness } from './service-harness'
import { testProject } from './helpers'

const NOW = new Date(2026, 11, 3, 15, 0, 0).getTime()
const TODAY = new Date(2026, 11, 3, 9, 0, 0).getTime()
const YESTERDAY = new Date(2026, 11, 2, 23, 0, 0).getTime()

let seq = 0
function step(providerId: string | undefined, tokens: number, cost?: number, startedAt?: number): StepRun {
  seq++
  return {
    path: `s${seq}`,
    stepId: `s${seq}`,
    title: `Step ${seq}`,
    kind: providerId ? 'generate' : 'command',
    status: 'succeeded',
    output: '',
    ...(providerId ? { providerId } : {}),
    ...(startedAt !== undefined ? { startedAt } : {}),
    usage: { inputTokens: tokens / 2, outputTokens: tokens / 2, ...(cost !== undefined ? { costUsd: cost } : {}) }
  }
}

function run(startedAt: number, steps: StepRun[], status: Run['status'] = 'succeeded'): Pick<Run, 'startedAt' | 'stepRuns' | 'status'> {
  return { startedAt, stepRuns: steps, status }
}

const PROVIDERS: Pick<ProviderConfig, 'id' | 'name' | 'dailyBudgetUsd' | 'dailyMaxTokens'>[] = [
  { id: 'api', name: 'Hosted API', dailyBudgetUsd: 2 },
  { id: 'cli', name: 'Local CLI', dailyMaxTokens: 10_000 },
  { id: 'idle', name: 'Idle' }
]

describe('tallyRun', () => {
  it('splits usage per provider, keeps unpriced tokens apart from cost, and skips steps a resume copied', () => {
    const t = tallyRun(run(TODAY, [step('api', 1000, 0.5), step('cli', 4000), step(undefined, 0), step('api', 9999, 9, TODAY - 60_000)]))
    expect(t.all).toEqual({ costUsd: 0.5, tokens: 5000, unpricedTokens: 4000, runs: 1 })
    expect(t.byProvider.get('api')).toEqual({ costUsd: 0.5, tokens: 1000, unpricedTokens: 0, runs: 1 })
    expect(t.byProvider.get('cli')).toEqual({ costUsd: 0, tokens: 4000, unpricedTokens: 4000, runs: 1 })
    expect([...t.priced]).toEqual(['api'])
  })
})

describe('spendReport', () => {
  it("counts only today's runs, all providers together and per provider, with each scope's limits", () => {
    const report = spendReport({
      runs: [run(TODAY, [step('api', 1000, 1.5)]), run(TODAY, [step('cli', 6000)]), run(YESTERDAY, [step('api', 50_000, 40)]), run(TODAY, [step('gone', 10, 0.01)])],
      providers: PROVIDERS,
      settings: { dailyBudgetUsd: 5, dailyMaxTokens: 100_000 },
      now: NOW
    })
    expect(report.since).toBe(new Date(2026, 11, 3).getTime())
    expect(report.all).toMatchObject({ scope: 'all', costUsd: 1.51, tokens: 7010, unpricedTokens: 6000, runs: 3, limit: { maxCostUsd: 5, maxTokens: 100_000 } })
    // `idle` has neither use nor a limit; a deleted provider still shows under its id.
    expect(report.providers.map((p) => [p.providerId, p.name, p.tokens, p.limit])).toEqual([
      ['api', 'Hosted API', 1000, { maxCostUsd: 2 }],
      ['gone', 'gone', 10, {}],
      ['cli', 'Local CLI', 6000, { maxTokens: 10_000 }]
    ])
  })
})

describe('estimateNextRun', () => {
  it('averages the recent successful runs, with the costliest as the upper end', () => {
    const e = estimateNextRun(
      [run(TODAY, [step('api', 1000, 1)]), run(TODAY, [step('api', 3000, 3), step('cli', 2000)]), run(TODAY, [step('api', 100_000, 100)], 'failed')],
      PROVIDERS
    )
    expect(e).toMatchObject({ sampleSize: 2, basis: 'succeeded', all: { costUsd: 2, highCostUsd: 3, tokens: 3000, highTokens: 5000 } })
    expect(e.providers.find((p) => p.providerId === 'api')).toMatchObject({ name: 'Hosted API', costUsd: 2, highCostUsd: 3, tokens: 2000 })
    // Never priced: tokens only, so no cost can be estimated for it.
    const cli = e.providers.find((p) => p.providerId === 'cli')!
    expect(cli).toMatchObject({ tokens: 1000, highTokens: 2000 })
    expect(cli.costUsd).toBeUndefined()
  })

  it('falls back to failed runs when none succeeded, caps the sample, and says when there is no history', () => {
    const failed = Array.from({ length: 15 }, (_, i) => run(TODAY, [step('api', (i + 1) * 100, 0)], 'failed'))
    expect(estimateNextRun(failed, PROVIDERS, 10)).toMatchObject({ sampleSize: 10, basis: 'finished', all: { tokens: 550 } })
    expect(estimateNextRun([run(TODAY, [], 'running')], PROVIDERS)).toMatchObject({ sampleSize: 0, basis: 'none' })
  })
})

describe('checkDailyLimits', () => {
  const report = (all: { cost: number; tokens: number }, api: { cost: number; tokens: number }): SpendReport => ({
    since: 0,
    all: { scope: 'all', name: 'All providers', costUsd: all.cost, tokens: all.tokens, unpricedTokens: 0, runs: 1, limit: { maxCostUsd: 5, maxTokens: 100_000 } },
    providers: [{ scope: 'provider', providerId: 'api', name: 'Hosted API', costUsd: api.cost, tokens: api.tokens, unpricedTokens: 0, runs: 1, limit: { maxCostUsd: 2 } }]
  })
  const estimate = estimateNextRun([run(TODAY, [step('api', 1000, 0.5)]), run(TODAY, [step('api', 1000, 1.5)])], PROVIDERS)

  it('blocks on a reached limit only for the scopes the run uses', () => {
    const used = report({ cost: 1, tokens: 1000 }, { cost: 2, tokens: 1000 })
    const blocked = checkDailyLimits(used, { providerIds: ['api'] })
    expect(blocked.blocking.map((b) => [b.scope, b.measure, b.level])).toEqual([['provider', 'cost', 'reached']])
    expect(blocked.blocking[0]!.message).toBe("Hosted API's daily budget of USD 2.00 is used up (USD 2.00 used). Raise it in Settings → Providers → Hosted API, or try again tomorrow.")
    // A run on another provider is not held back by this provider's limit.
    expect(checkDailyLimits(used, { providerIds: ['cli'] }).blocking).toEqual([])
  })

  it('warns when a typical run will pass a limit, and more softly when only the costliest one would', () => {
    // Mean 1.0, high 1.5. Spent 0.9 of 2: typical run -> 1.9 (fits), costliest -> 2.4 (passes).
    const might = checkDailyLimits(report({ cost: 0.9, tokens: 0 }, { cost: 0.9, tokens: 0 }), { providerIds: ['api'], estimate })
    expect(might.blocking).toEqual([])
    expect(might.warnings.map((w) => [w.scope, w.level])).toEqual([['provider', 'may-exceed']])
    // Spent 4.5 of 5 overall: a typical run passes it.
    const will = checkDailyLimits(report({ cost: 4.5, tokens: 0 }, { cost: 0, tokens: 0 }), { providerIds: ['api'], estimate })
    expect(will.warnings.map((w) => [w.scope, w.measure, w.level])).toEqual([['all', 'cost', 'will-exceed']])
    expect(will.warnings[0]!.message).toMatch(/^Today's budget of USD 5\.00 will likely be passed: USD 4\.50 used so far, and a run of this factory uses about USD 1\.00 \(average of the last 2 runs\)\.$/)
    // Plenty left: nothing to say.
    expect(checkDailyLimits(report({ cost: 0, tokens: 0 }, { cost: 0, tokens: 0 }), { providerIds: ['api'], estimate })).toEqual({ blocking: [], warnings: [] })
  })
})

describe('plannedProviders', () => {
  const providers: ProviderLike[] = [
    { id: 'api', name: 'API', kind: 'anthropic-api', enabled: true, defaultModel: 'm', models: [] },
    { id: 'cli', name: 'CLI', kind: 'cli', enabled: true, defaultModel: '', models: [] }
  ]
  const factory = (patch: Partial<Factory>): Pick<Factory, 'steps' | 'providerId' | 'model' | 'modelStrategy'> & Partial<Pick<Factory, 'tierModels'>> => ({
    steps: [
      { id: 'p', title: 'Plan', kind: 'plan', prompt: 'x' },
      { id: 'c', title: 'Cmd', kind: 'command', prompt: 'ls' },
      { id: 'off', title: 'Off', kind: 'generate', prompt: 'x', providerId: 'cli', disabled: true },
      { id: 'l', title: 'Loop', kind: 'loop', prompt: '', steps: [{ id: 'g', title: 'Gen', kind: 'generate', prompt: 'x', providerId: 'cli' }] }
    ] as Factory['steps'],
    providerId: undefined,
    model: undefined,
    modelStrategy: undefined,
    ...patch
  })

  it('follows the model strategy into loops, ignores disabled and command steps, and flags `auto`', () => {
    expect(plannedProviders({ factory: factory({}), providers })).toEqual({ providerIds: ['cli'], auto: true })
    expect(plannedProviders({ factory: factory({ providerId: 'api' }), providers })).toEqual({ providerIds: ['api', 'cli'], auto: false })
    expect(plannedProviders({ factory: factory({ tierModels: { strong: { providerId: 'api' } } }), providers })).toEqual({ providerIds: ['api', 'cli'], auto: false })
    expect(plannedProviders({ factory: factory({}), providers, override: { providerId: 'api' } })).toEqual({ providerIds: ['api', 'cli'], auto: false }) // the step's own provider still wins in the loop
  })
})

/* ---------------------------------------------------------------- services */

async function setup(answer = () => 'answer '.repeat(50)) {
  const model = await fakeModel(answer)
  const h = await harness()
  const ollama = (await h.api.providers.list()).find((p) => p.id === 'ollama')!
  // Priced and unpriced providers behind the same fake model.
  await h.api.providers.save({ ...ollama, baseUrl: model.url, enabled: true, defaultModel: 'local', pricing: { '*': { inputPerMTok: 5000, outputPerMTok: 5000 } } })
  await h.api.providers.save({ ...ollama, id: 'second', name: 'Second', builtin: false, baseUrl: model.url, enabled: true, defaultModel: 'local', pricing: undefined })
  const make = async (name: string, providerId: string): Promise<Factory> => {
    const created = await h.api.factories.createFromTemplate('pr-description', name, await testProject(h.api))
    return h.api.factories.save({ ...created, providerId, steps: [{ ...created.steps[0]!, id: 'review', title: 'Review', kind: 'generate', prompt: 'do {{input}}' }] })
  }
  return { h, priced: await make('Priced', 'ollama'), unpriced: await make('Unpriced', 'second') }
}

async function runToEnd(h: Harness, factoryId: string, input = 'go'): Promise<Run> {
  const { runId } = await h.api.runs.start({ factoryId, input })
  await h.finished(runId)
  return (await h.api.runs.get(runId))!
}

describe('daily limits in the app services', () => {
  it("reports today's use overall and per provider", async () => {
    const { h, priced, unpriced } = await setup()
    const a = await runToEnd(h, priced.id)
    const b = await runToEnd(h, unpriced.id)
    const today = await h.api.spend.today()
    const tokens = (r: Run) => r.usage.inputTokens + r.usage.outputTokens
    expect(today.all).toMatchObject({ tokens: tokens(a) + tokens(b), unpricedTokens: tokens(b), runs: 2 })
    expect(today.all.costUsd).toBeCloseTo(a.usage.costUsd!, 10)
    expect(today.providers.map((p) => p.providerId).sort()).toEqual(['ollama', 'second'])
  })

  it('refuses a run on a provider whose token limit is used up, and only on that provider', async () => {
    const { h, priced, unpriced } = await setup()
    await runToEnd(h, unpriced.id)
    const second = (await h.api.providers.list()).find((p) => p.id === 'second')!
    await h.api.providers.save({ ...second, dailyMaxTokens: 1 })
    await expect(h.api.runs.start({ factoryId: unpriced.id, input: 'again' })).rejects.toThrow(/Second's daily token limit of 1 tokens is used up/)
    // The other provider is not held back, and nor is a run of the same factory sent elsewhere.
    await expect(runToEnd(h, priced.id)).resolves.toMatchObject({ status: 'succeeded' })
    const moved = await h.api.runs.start({ factoryId: unpriced.id, input: 'elsewhere', providerId: 'ollama' })
    await h.finished(moved.runId)
  })

  it('counts unpriced tokens against the token limit for all providers', async () => {
    const { h, unpriced } = await setup()
    await runToEnd(h, unpriced.id)
    await h.api.settings.set({ dailyMaxTokens: 1 })
    await expect(h.api.runs.start({ factoryId: unpriced.id, input: 'x' })).rejects.toThrow(/Today's token limit of 1 tokens is used up/)
    await h.api.settings.set({ dailyMaxTokens: undefined })
    await runToEnd(h, unpriced.id)
  })

  it('forecasts the next run from history and warns before a limit is passed', async () => {
    const { h, priced } = await setup()
    const empty = await h.api.spend.forecast({ factoryId: priced.id })
    expect(empty).toMatchObject({ estimate: { sampleSize: 0 }, providerIds: ['ollama'], check: { blocking: [], warnings: [] } })

    const first = await runToEnd(h, priced.id)
    const cost = first.usage.costUsd!
    // Room for less than one more run: warned, not refused.
    await h.api.settings.set({ dailyBudgetUsd: cost * 1.5 })
    const forecast = await h.api.spend.forecast({ factoryId: priced.id })
    expect(forecast.estimate.sampleSize).toBe(1)
    expect(forecast.estimate.all.costUsd).toBeCloseTo(cost, 10)
    expect(forecast.check.blocking).toEqual([])
    expect(forecast.check.warnings.map((w) => [w.scope, w.measure, w.level])).toEqual([['all', 'cost', 'will-exceed']])
    await runToEnd(h, priced.id) // a warning does not stop the run...
    await expect(h.api.runs.start({ factoryId: priced.id, input: 'third' })).rejects.toThrow(/Today's budget of USD .* is used up/) // ...the next one is refused
    expect((await h.api.spend.forecast({ factoryId: priced.id })).check.blocking).toHaveLength(1)
  })

  it('rejects malformed forecast requests', async () => {
    const { h } = await setup()
    await expect(h.api.spend.forecast({ factoryId: 'nope' })).rejects.toThrow(/Factory not found/)
    await expect(h.api.spend.forecast({ factoryId: 42 as unknown as string })).rejects.toThrow(/Invalid factory id/)
    await expect(h.api.spend.forecast(null as unknown as { factoryId: string })).rejects.toThrow(/Invalid request/)
  })
})

describe('limits inside wider limits (ADR-0052)', () => {
  const ceilings = globalCeilings({ dailyBudgetUsd: 5, dailyMaxTokens: 10_000 })

  it('refuses a narrower limit above the daily limit for all providers, and notes one saved before it was lowered', () => {
    expect(ceilingProblem('cost', 5, ceilings)).toBeUndefined()
    expect(ceilingProblem('cost', 6, ceilings)).toBe('At most USD 5.00: the daily budget for all providers (Settings → Providers) is lower.')
    expect(ceilingProblem('tokens', 20_000, ceilings)).toMatch(/^At most 10,000 tokens: the daily token limit/)
    expect(ceilingProblem('cost', 999, globalCeilings({}))).toBeUndefined()
    expect(ceilingProblem('cost', undefined, ceilings)).toBeUndefined()
    expect(cappedNote('cost', 6, ceilings)).toBe('Capped at USD 5.00 by the daily budget for all providers.')
    expect(cappedNote('tokens', 100, ceilings)).toBeUndefined()
  })

  it('freezes only the limits that are set, and applies the lower of factory budget and daily limit', () => {
    expect(runDailyLimits({}, [{ id: 'a', name: 'A' }])).toBeUndefined()
    expect(runDailyLimits({ dailyBudgetUsd: 5 }, [{ id: 'a', name: 'A', dailyMaxTokens: 100 }, { id: 'b', name: 'B' }])).toEqual({
      all: { maxCostUsd: 5 },
      providers: { a: { name: 'A', maxTokens: 100 } }
    })
    expect(effectiveRunBudget({ maxCostUsd: 50, maxTokens: 10 }, { all: { maxCostUsd: 5 } })).toEqual({ maxCostUsd: 5, maxTokens: 10 })
    expect(effectiveRunBudget(undefined, { all: { maxTokens: 7 } })).toEqual({ maxTokens: 7 })
    expect(effectiveRunBudget(undefined, undefined)).toBeUndefined()
  })

  it("counts only this run's own steps against the frozen limits", () => {
    const limits = { all: { maxTokens: 100 } }
    expect(runLimitExceeded({ startedAt: TODAY, stepRuns: [step('a', 80)], dailyLimits: limits })).toBeUndefined()
    expect(runLimitExceeded({ startedAt: TODAY, stepRuns: [step('a', 80), step('a', 40)], dailyLimits: limits })).toMatch(/^Budget exceeded: 120 tokens/)
    // A resumed step was spent by the earlier run.
    expect(runLimitExceeded({ startedAt: TODAY, stepRuns: [step('a', 500, undefined, YESTERDAY), step('a', 40)], dailyLimits: limits })).toBeUndefined()
    expect(runLimitExceeded({ startedAt: TODAY, stepRuns: [step('a', 500)] })).toBeUndefined()
  })
})
