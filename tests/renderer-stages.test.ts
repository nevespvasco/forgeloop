import { describe, expect, it } from 'vitest'
import type { ProviderView, Run, StepRun } from '@shared/domain'
import { buildStages, expectedModel, inferredOverride } from '../src/renderer/src/lib/stages'
import { buildTimeline } from '../src/renderer/src/lib/timeline'
import { factory, step } from './engine-helpers'

const view = (id: string, extra: Partial<ProviderView> = {}): ProviderView => ({
  id, name: id, kind: 'cli', command: 'x', enabled: true, description: '', defaultModel: '', models: [],
  requiresKey: false, args: [], promptVia: 'stdin', timeoutSec: 900, builtin: false, hasSecret: false, ...extra
})
const providers = [view('cli', { name: 'Claude CLI', defaultModel: 'sonnet' }), view('api', { name: 'Claude API' })]

const sr = (path: string, extra: Partial<StepRun> = {}): StepRun => {
  const stepId = path.split('/').at(-1) ?? path
  return { path, stepId, title: stepId.toUpperCase(), kind: 'custom', status: 'succeeded', output: '', ...extra }
}

const f = factory(
  [
    step({ id: 'checkout', kind: 'command', prompt: '', command: 'git status' }),
    step({ id: 'implement', kind: 'generate', prompt: 'i' }),
    step({ id: 'review', kind: 'review', prompt: 'r' }),
    step({
      id: 'revise',
      kind: 'loop',
      prompt: '',
      maxIterations: 3,
      steps: [step({ id: 'fix', kind: 'refine', prompt: 'f' }), step({ id: 'check', kind: 'review', prompt: 'c', model: 'opus' })]
    }),
    step({ id: 'publish', kind: 'document', prompt: 'd', disabled: true })
  ],
  { providerId: 'cli' }
)

const makeRun = (stepRuns: StepRun[], extra: Partial<Run> = {}): Run => ({
  id: 'r', factoryId: f.id, factoryName: f.name, input: 'task', status: 'running', startedAt: 0, stepRuns,
  usage: { inputTokens: 0, outputTokens: 0 }, factory: f, ...extra
})

const stagesOf = (run: Run, now = 10_000) => buildStages(run, buildTimeline(run), now, { providers })

describe('buildStages', () => {
  const run = makeRun([
    sr('checkout', { kind: 'command', exitCode: 0, startedAt: 0, finishedAt: 1_000 }),
    sr('implement', { kind: 'generate', status: 'running', startedAt: 2_000, providerId: 'cli', providerName: 'Claude CLI', model: 'opus' })
  ])

  it('gives one stage per top-level step, in order, with status, duration and detail', () => {
    const stages = stagesOf(run)
    expect(stages.map((s) => [s.path, s.status])).toEqual([
      ['checkout', 'succeeded'],
      ['implement', 'running'],
      ['review', 'pending'],
      ['revise', 'pending'],
      ['publish', 'skipped']
    ])
    expect(stages[0]).toMatchObject({ durationMs: 1_000, detail: 'exit 0', models: [] })
    expect(stages[1]?.durationMs).toBe(8_000)
    expect(stages[3]?.detail).toBe('Up to 3 iterations')
    expect(stages[4]?.models).toEqual([])
  })

  it('marks only the first live step as current', () => {
    expect(stagesOf(run).filter((s) => s.current).map((s) => s.path)).toEqual(['implement'])
    expect(stagesOf(makeRun([sr('checkout', { kind: 'command' })], { status: 'succeeded' })).some((s) => s.current)).toBe(false)
  })

  it('shows the model a step used, and the expected model for one that has not started', () => {
    const [, implement, review] = stagesOf(run)
    expect(implement?.models).toEqual([{ label: 'Claude CLI · opus', short: 'opus', expected: false }])
    expect(review?.models).toEqual([{ label: 'Claude CLI · sonnet', short: 'sonnet', expected: true }])
  })

  it('lists the distinct models of a loop with the steps that use them, preferring what ran', () => {
    const looped = makeRun([
      ...run.stepRuns,
      sr('revise', { kind: 'loop', status: 'running', startedAt: 3_000 }),
      sr('revise#2/fix', { kind: 'refine', status: 'running', iteration: 2, providerId: 'api', providerName: 'Claude API', model: 'haiku' })
    ])
    const revise = stagesOf(looped).find((s) => s.path === 'revise')
    expect(revise?.detail).toBe('Iteration 2 of 3')
    expect(revise?.models).toEqual([
      { label: 'Claude API · haiku', short: 'haiku', expected: false, steps: ['fix'] },
      { label: 'Claude CLI · opus', short: 'opus', expected: true, steps: ['check'] }
    ])
  })
})

describe('expected models', () => {
  it('applies a run-level override recovered from a step that already resolved through it', () => {
    const stepRuns = [sr('implement', { kind: 'generate', providerId: 'api', providerName: 'Claude API', model: 'big', modelSource: { provider: 'run', model: 'run' } })]
    expect(inferredOverride({ stepRuns })).toEqual({ providerId: 'api', model: 'big' })
    const review = f.steps[2]!
    expect(expectedModel(review, makeRun(stepRuns), { providers })?.label).toBe('Claude API · big')
  })

  it('uses the tier tables frozen on the run and gives up when nothing picks a provider', () => {
    const plain = factory([step({ id: 'plan', kind: 'plan', prompt: 'p' })])
    const named = { ...plain, providerId: 'api' }
    expect(expectedModel(named.steps[0]!, { factory: named, stepRuns: [], providerTierModels: { api: { strong: 'deep' } } }, { providers })?.short).toBe('deep')
    const base = { factory: plain, stepRuns: [] }
    expect(expectedModel(plain.steps[0]!, base, { providers })).toBeUndefined()
    expect(expectedModel(plain.steps[0]!, base, { providers, defaultProviderId: 'cli' })?.label).toBe('Claude CLI · sonnet')
    expect(expectedModel(step({ id: 'c', kind: 'command', prompt: '', command: 'ls' }), base, { providers })).toBeUndefined()
  })
})
