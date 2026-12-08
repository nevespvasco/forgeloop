import { describe, expect, it } from 'vitest'
import { DIFFICULTY_LEVELS, SKILL_KEEP_ABOVE, suggestSkillsJudged, suggestStepTiersJudged, tierFromScore, type PlannerAssist } from '../src/core/planner'
import { TypesafeClient } from '../src/core/integrations/typesafe'
import { TYPESAFE_KEY, connect, fakeModel, harness, json, startServer } from './service-harness'

type Question = { type: string; instructions: string; criteria?: string[] }

/** A fake TypeSafe that answers every question through `answer(id, question)`. */
async function fakeAnswers(answer: (id: string, q: Question) => unknown) {
  const bodies: { state: unknown; questions: Record<string, Question> }[] = []
  const server = await startServer((req, res, body) => {
    if (req.headers.authorization !== `Bearer ${TYPESAFE_KEY}`) return json(res, 401, { detail: 'no' })
    const payload = JSON.parse(body) as { state: unknown; questions: Record<string, Question> }
    bodies.push(payload)
    json(res, 200, { model: 'jev-1', answers: Object.fromEntries(Object.entries(payload.questions).map(([id, q]) => [id, answer(id, q)])), usage: { input_tokens: 1, output_tokens: 1 } })
  })
  return { url: server.url, bodies, requests: server.requests }
}

const client = (url: string) =>
  new TypesafeClient({ settings: async () => ({ enabled: true, apiUrl: url, model: 'jev-latest', planner: true, ci: false }), key: async () => TYPESAFE_KEY, retryDelayMs: 0 })

describe('TypeSafe client: scores and several questions at once', () => {
  it('sends the levels in order and returns the score', async () => {
    const ts = await fakeAnswers(() => ({ type: 'score', score: 1.4, confidence: 0.5, legend: {}, probabilities: {} }))
    const score = await client(ts.url).score({ state: { step: 'x' }, question: 'How hard?', criteria: ['a', 'b', 'c'] })
    expect(score).toBe(1.4)
    expect(ts.bodies[0]).toMatchObject({ state: { step: 'x' }, questions: { condition: { type: 'score', instructions: 'How hard?', criteria: ['a', 'b', 'c'] } } })
  })

  it('leaves out a score outside the levels and refuses a bad level list', async () => {
    const ts = await fakeAnswers(() => ({ type: 'score', score: 7 }))
    expect(await client(ts.url).score({ state: 's', question: 'q', criteria: ['a', 'b'] })).toBeUndefined()
    await expect(client(ts.url).score({ state: 's', question: 'q', criteria: ['only one'] })).rejects.toThrow(/between 2 and 10/)
  })

  it('asks every noul question in one request and keeps only valid answers', async () => {
    const ts = await fakeAnswers((id) => (id === 'b' ? { type: 'noul', noul: 3 } : { type: 'noul', noul: 0.8 }))
    const answers = await client(ts.url).noulMany({ state: { task: 't' }, questions: { a: 'qa', b: 'qb', c: '   ' } })
    expect(answers).toEqual({ a: 0.8 })
    expect(ts.requests).toHaveLength(1)
  })
})

describe('planner with TypeSafe: pure parts', () => {
  it('maps a score to a tier', () => {
    expect([0, 0.6, 0.7, 1, 1.3, 1.4, 2].map(tierFromScore)).toEqual(['fast', 'fast', 'balanced', 'balanced', 'balanced', 'strong', 'strong'])
  })

  it('rates only model steps and drops the ones that came back unrated', async () => {
    const scores: Record<string, number | undefined> = { a: 0.1, b: 1.9, c: undefined }
    const assist: PlannerAssist = {
      score: async ({ state }) => scores[(state as { step: { title: string } }).step.title],
      noulMany: async () => ({})
    }
    const result = await suggestStepTiersJudged(
      assist,
      { steps: [{ id: '1', title: 'a', kind: 'generate', prompt: 'p' }, { id: '2', title: 'b', kind: 'plan', prompt: 'p' }, { id: '3', title: 'c', kind: 'review', prompt: 'p' }, { id: '4', title: 'sh', kind: 'command', prompt: 'ls' }] },
      new AbortController().signal
    )
    expect(result.map((r) => [r.id, r.tier])).toEqual([['1', 'fast'], ['2', 'strong']])
    expect(result[1]?.why).toMatch(/1\.9 of 2/)
    expect(DIFFICULTY_LEVELS).toHaveLength(3)
  })

  it('keeps the skills judged likely to help and asks only with names', async () => {
    const seen: Record<string, string>[] = []
    const assist: PlannerAssist = {
      score: async () => undefined,
      noulMany: async ({ questions }) => (seen.push(questions), { s0: 0.9, s1: SKILL_KEEP_ABOVE - 0.01, s2: SKILL_KEEP_ABOVE })
    }
    const kept = await suggestSkillsJudged(assist, 'fix the bug', ['review', 'docs', 'tests'], new AbortController().signal)
    expect(kept).toEqual(['review', 'tests'])
    expect(JSON.stringify(seen)).toContain('named \\"review\\"')
    expect(await suggestSkillsJudged(assist, 'task', [], new AbortController().signal)).toEqual([])
  })
})

describe('planner with TypeSafe: through the real services', () => {
  const steps = [{ id: 's1', title: 'Rename', kind: 'generate' as const, prompt: 'rename the variable' }]

  async function setup(typesafePlanner: boolean, modelAnswer: string) {
    const model = await fakeModel(() => modelAnswer)
    const h = await harness()
    const ollama = (await h.api.providers.list()).find((p) => p.id === 'ollama')!
    await h.api.providers.save({ ...ollama, baseUrl: model.url, enabled: true, defaultModel: 'local' })
    return { h, model }
  }

  it('rates steps with TypeSafe when the planner switch is on, without asking the model', async () => {
    const ts = await fakeAnswers(() => ({ type: 'score', score: 0.2 }))
    const { h, model } = await setup(true, '[]')
    await connect(h, { typesafe: ts.url, typesafePlanner: true })
    const out = await h.api.planner.suggestTiers({ steps, providerId: 'ollama' })
    expect(out).toEqual([expect.objectContaining({ id: 's1', tier: 'fast' })])
    expect(model.prompts).toHaveLength(0)
  })

  it('never contacts TypeSafe while the planner switch is off', async () => {
    const ts = await fakeAnswers(() => ({ type: 'score', score: 0.2 }))
    const { h, model } = await setup(false, '[{"id":"s1","tier":"balanced","why":"ok"}]')
    await connect(h, { typesafe: ts.url, typesafePlanner: false })
    const out = await h.api.planner.suggestTiers({ steps, providerId: 'ollama' })
    expect(out).toEqual([expect.objectContaining({ id: 's1', tier: 'balanced' })])
    expect(ts.requests).toHaveLength(0)
    expect(model.prompts).toHaveLength(1)
  })

  it('falls back to the model when TypeSafe cannot answer', async () => {
    const { h } = await setup(true, '[{"id":"s1","tier":"strong","why":"hard"}]')
    await connect(h, { typesafe: 'http://127.0.0.1:1', typesafePlanner: true })
    const out = await h.api.planner.suggestTiers({ steps, providerId: 'ollama' })
    expect(out).toEqual([expect.objectContaining({ id: 's1', tier: 'strong' })])
  })
})
