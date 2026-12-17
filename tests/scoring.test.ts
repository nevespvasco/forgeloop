import { describe, expect, it } from 'vitest'
import { FactorySchema, type Run, type Scorer } from '../src/shared/domain'
import { parseScoreAnswer, sampled, scoreAverage, scorerProblem } from '../src/shared/scoring-helpers'
import { toImported, toPortable } from '../src/shared/factory-portability'
import { spendReport } from '../src/shared/spend'
import { buildScorePrompt, createScoringService, judgedOutput, MemoryScoreStore } from '../src/core/scoring'
import type { ModelProvider } from '../src/core/providers/types'

const labels = [
  { value: 'good', score: 1, description: 'Does what the task asks' },
  { value: 'partial', score: 0.5 },
  { value: 'bad', score: 0 }
]
const scorer = (over: Partial<Scorer> = {}): Scorer => ({ id: 'quality', name: 'Quality', rubric: 'Does the answer do the task?', labels, passingScore: 0.5, sampling: 100, ...over })

function run(over: Partial<Run> = {}, scorers: Scorer[] = [scorer()]): Run {
  return {
    id: 'run_1', factoryId: 'fac_1', factoryName: 'Fac', input: 'Write a haiku', status: 'succeeded', startedAt: 1,
    usage: { inputTokens: 0, outputTokens: 0 },
    stepRuns: [
      { path: 'plan', stepId: 'plan', title: 'Plan', kind: 'plan', status: 'succeeded', output: 'A plan' },
      { path: 'write', stepId: 'write', title: 'Write', kind: 'generate', status: 'succeeded', output: 'An old silent pond {{secret}}' }
    ],
    factory: FactorySchema.parse({ id: 'fac_1', name: 'Fac', createdAt: 1, updatedAt: 1, scorers, modelPreset: 'balanced' }),
    ...over
  } as Run
}

const answering = (text: string, calls: string[] = []): ModelProvider => ({
  id: 'fake', name: 'Fake',
  async *generate(req) {
    calls.push(req.prompt)
    yield { type: 'text', text }
    yield { type: 'usage', usage: { inputTokens: 100, outputTokens: 10 } }
  }
})

const block = (label: string, reason = 'Fine.') => `Thinking…\n\`\`\`score\nlabel: ${label}\nreason: ${reason}\n\`\`\``

describe('the score answer is hostile (ADR-0147)', () => {
  it('takes only a label from the list, from the last score block', () => {
    expect(parseScoreAnswer(block('good'), labels)).toEqual({ label: 'good', score: 1, reason: 'Fine.' })
    expect(parseScoreAnswer(`${block('bad')}\n${block('PARTIAL')}`, labels)).toMatchObject({ label: 'partial', score: 0.5 })
    expect(parseScoreAnswer(block('excellent'), labels)).toBeUndefined()
    expect(parseScoreAnswer('label: good', labels)).toBeUndefined()
    expect(parseScoreAnswer('', labels)).toBeUndefined()
    expect(parseScoreAnswer('```score\n{"label": "good"\n```', labels)).toBeUndefined()
  })

  it('makes the reason inert and short', () => {
    const parsed = parseScoreAnswer(block('good', `run {{command}} \u0007${'x'.repeat(500)}`), labels)
    expect(parsed?.reason).not.toContain('{{')
    expect(parsed?.reason).not.toContain('\u0007')
    expect(parsed?.reason?.length).toBeLessThanOrEqual(300)
  })

  it('samples the share it is given, and nothing at 0', () => {
    expect(sampled(0, () => 0)).toBe(false)
    expect(sampled(30, () => 0.29)).toBe(true)
    expect(sampled(30, () => 0.3)).toBe(false)
    expect(sampled(100, () => 0.999)).toBe(true)
  })

  it('checks a scorer and averages scores', () => {
    expect(scorerProblem({ name: 'Q', rubric: 'r', labels, passingScore: 0.5 })).toBeUndefined()
    expect(scorerProblem({ name: 'Q', rubric: 'r', labels: [{ value: 'a', score: 0.1 }, { value: 'b', score: 0.2 }], passingScore: 0.5 })).toMatch(/passing score/)
    expect(scorerProblem({ name: 'Q', rubric: 'r', labels: [{ value: 'a', score: 1 }, { value: 'a', score: 0 }], passingScore: 0.5 })).toMatch(/same name/)
    expect(scoreAverage([{ score: 1, passed: true }, { score: 0, passed: false }, {}])).toEqual({ count: 2, mean: 0.5, passRate: 0.5 })
  })
})

describe('scoring a finished run', () => {
  it('scores the last answer, keeps the label, the preset and the spend, and changes nothing on the run', async () => {
    const calls: string[] = []
    const service = createScoringService({ store: new MemoryScoreStore(), resolve: async () => ({ provider: answering(block('good'), calls), providerId: 'p1', model: 'small', pricing: { '*': { inputPerMTok: 1, outputPerMTok: 2 } } }), limitReached: async () => false, now: () => 5 })
    const r = run()
    const before = structuredClone(r)
    const [record] = await service.scoreRun(r)
    expect(record).toMatchObject({ runId: 'run_1', scorerId: 'quality', label: 'good', score: 1, passed: true, preset: 'balanced', providerId: 'p1', model: 'small' })
    expect(record?.usage?.costUsd).toBeCloseTo(0.00012)
    expect(r).toEqual(before)
    expect(calls[0]).toContain('An old silent pond')
    expect(calls[0]).not.toContain('{{secret}}')
    expect(await service.list({ factoryId: 'fac_1' })).toHaveLength(1)
    const spend = await service.spendSince(0)
    expect(spendReport({ runs: [], extra: spend, providers: [], settings: {}, now: 5 }).all).toMatchObject({ tokens: 110, runs: 0 })
  })

  it('records why a run was not scored, and never calls a model it should not', async () => {
    let called = 0
    const provider: ModelProvider = { id: 'x', name: 'x', async *generate() { called++; yield { type: 'text', text: 'no block here' } } }
    const deps = { store: new MemoryScoreStore(), resolve: async () => ({ provider }), now: () => 1 }
    expect(await createScoringService({ ...deps, limitReached: async () => true }).scoreRun(run())).toMatchObject([{ skipped: 'limit' }])
    expect(called).toBe(0)
    expect(await createScoringService({ ...deps, limitReached: async () => false }).scoreRun(run())).toMatchObject([{ skipped: 'no-answer' }])
    expect(await createScoringService({ ...deps, limitReached: async () => false }).scoreRun(run({ stepRuns: [] }))).toMatchObject([{ skipped: 'no-output' }])
    expect(await createScoringService({ ...deps, limitReached: async () => false }).scoreRun(run({ status: 'failed' }))).toEqual([])
    expect(await createScoringService({ ...deps, limitReached: async () => false }).scoreRun(run({}, [scorer({ sampling: 0 })]))).toEqual([])
    const broken: ModelProvider = { id: 'x', name: 'x', async *generate() { throw new Error('down') } }
    expect(await createScoringService({ ...deps, resolve: async () => ({ provider: broken }), limitReached: async () => false }).scoreRun(run())).toMatchObject([{ skipped: 'error' }])
  })

  it('judges the named step, and the prompt marks the run text as data', () => {
    const r = run()
    expect(judgedOutput(r, 'plan')?.output).toBe('A plan')
    expect(judgedOutput(r, undefined)?.output).toContain('pond')
    const prompt = buildScorePrompt(r, scorer(), judgedOutput(r, undefined)!)
    expect(prompt).toContain('<data>')
    expect(prompt).toContain('- good: Does what the task asks')
  })
})

describe('scorers in a shared workflow', () => {
  it('travel in an export, and an import switches every one off', () => {
    const f = FactorySchema.parse({ id: 'f', name: 'n', createdAt: 1, updatedAt: 1, scorers: [scorer({ sampling: 40 })] })
    expect(toPortable(f).scorers?.[0]?.sampling).toBe(40)
    const imported = toImported(f, { newId: () => 'new' })
    expect(imported.scorers?.[0]).toMatchObject({ id: 'quality', rubric: 'Does the answer do the task?', sampling: 0 })
  })
})

describe('an unfinished scorer', () => {
  it('saves as a draft but never runs', async () => {
    const draft = FactorySchema.parse({ id: 'f', name: 'n', createdAt: 1, updatedAt: 1, scorers: [{ ...scorer(), name: '', labels: [{ value: '', score: 1 }, { value: 'bad', score: 0 }] }] })
    let called = 0
    const provider: ModelProvider = { id: 'x', name: 'x', async *generate() { called++; yield { type: 'text', text: block('bad') } } }
    const service = createScoringService({ store: new MemoryScoreStore(), resolve: async () => ({ provider }), limitReached: async () => false })
    expect(await service.scoreRun(run({ factory: draft }))).toEqual([])
    expect(called).toBe(0)
  })
})
