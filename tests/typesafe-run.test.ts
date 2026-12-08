import { describe, expect, it } from 'vitest'
import type { Factory, Run, RunEvent } from '../src/shared/domain'
import { exportFactory, importFactory } from '../src/core/portability'
import { TYPESAFE_KEY, connect, fakeModel, fakeTypesafe, harness, type Harness } from './service-harness'
import { testProject } from './helpers'

const QUESTION = 'Did the review find a problem that must be fixed?'

/** A review step, then a fix step that only runs when TypeSafe says the review found something. */
async function reviewAndFix(h: Harness, modelUrl: string): Promise<Factory> {
  const ollama = (await h.api.providers.list()).find((p) => p.id === 'ollama')!
  await h.api.providers.save({ ...ollama, baseUrl: modelUrl, enabled: true, defaultModel: 'local' })
  const created = await h.api.factories.createFromTemplate('pr-description', 'Reviewer', await testProject(h.api))
  const base = created.steps[0]!
  return h.api.factories.save({
    ...created,
    providerId: 'ollama',
    steps: [
      { ...base, id: 'review', title: 'Review', prompt: 'review' },
      { ...base, id: 'fix', title: 'Fix', prompt: 'fix: {{previous}}', when: { source: 'previous', op: 'judged', value: '', question: QUESTION } }
    ]
  })
}

const waitFor = async (check: () => boolean): Promise<void> => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 10))
  expect(check()).toBe(true)
}

describe('judged conditions through the real services', () => {
  it('asks TypeSafe, records the answer in the audit trail, and runs the step on a yes', async () => {
    const model = await fakeModel((prompt) => (prompt === 'review' ? 'Found an unchecked input.' : 'fixed'))
    const ts = await fakeTypesafe({ noul: 0.97 })
    const h = await harness()
    await connect(h, { typesafe: ts.url })
    const factory = await reviewAndFix(h, model.url)

    const { runId } = await h.api.runs.start({ factoryId: factory.id, input: 'go' })
    await h.finished(runId)
    const run = (await h.api.runs.get(runId)) as Run
    expect(run.status).toBe('succeeded')
    expect(run.stepRuns.find((s) => s.path === 'fix')?.status).toBe('succeeded')
    expect(ts.asked).toEqual([{ question: QUESTION, text: 'Found an unchecked input.', model: 'jev-latest', auth: `Bearer ${TYPESAFE_KEY}` }])

    const events = await h.api.runs.events(runId)
    const judged = events.filter((e): e is Extract<RunEvent, { type: 'condition.judged' }> => e.type === 'condition.judged')
    expect(judged).toEqual([expect.objectContaining({ path: 'fix', question: QUESTION, outcome: 'yes', probability: 0.97 })])
    // The audit trail stays gap-free with the new event in it.
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1))
    expect(JSON.stringify([events, await h.api.settings.get(), await h.api.runs.get(runId)])).not.toContain(TYPESAFE_KEY)
  })

  it('skips the step on a no and does not stop the run', async () => {
    const model = await fakeModel(() => 'All good.')
    const ts = await fakeTypesafe({ noul: 0.02 })
    const h = await harness()
    await connect(h, { typesafe: ts.url })
    const factory = await reviewAndFix(h, model.url)
    const { runId } = await h.api.runs.start({ factoryId: factory.id, input: 'go' })
    await h.finished(runId)
    const run = (await h.api.runs.get(runId)) as Run
    expect(run.status).toBe('succeeded')
    expect(run.stepRuns.find((s) => s.path === 'fix')).toMatchObject({ status: 'skipped', skipReason: expect.stringMatching(/answered no/) })
  })

  it('with TypeSafe switched off, contacts nobody and asks the person at a condition gate', async () => {
    const model = await fakeModel(() => 'output')
    const ts = await fakeTypesafe()
    const h = await harness() // never connected
    const factory = await reviewAndFix(h, model.url)

    const { runId } = await h.api.runs.start({ factoryId: factory.id, input: 'go' })
    await waitFor(() => h.events.some((e) => e.runId === runId && e.type === 'approval.requested'))
    const asked = h.events.find((e) => e.runId === runId && e.type === 'approval.requested') as Extract<RunEvent, { type: 'approval.requested' }>
    expect(asked.gate).toBe('condition')
    expect(asked.path).toBe('fix')
    expect(asked.step.pendingCommand?.text).toMatch(/could not answer \(TypeSafe is switched off/)
    expect(ts.requests).toHaveLength(0)

    await h.api.runs.resolveApproval(runId, 'fix', { action: 'approve' })
    await h.finished(runId)
    const run = (await h.api.runs.get(runId)) as Run
    expect(run.status).toBe('succeeded')
    expect(run.stepRuns.find((s) => s.path === 'fix')?.status).toBe('succeeded')
  })

  it('with a switched-on TypeSafe that has no key, asks the person too', async () => {
    const model = await fakeModel(() => 'output')
    const ts = await fakeTypesafe()
    const h = await harness()
    await connect(h, { typesafe: ts.url })
    await h.api.integrations.clearSecret('typesafe')
    const factory = await reviewAndFix(h, model.url)
    const { runId } = await h.api.runs.start({ factoryId: factory.id, input: 'go' })
    await waitFor(() => h.events.some((e) => e.runId === runId && e.type === 'approval.requested'))
    expect((h.events.find((e) => e.runId === runId && e.type === 'approval.requested') as Extract<RunEvent, { type: 'approval.requested' }>).step.pendingCommand?.text).toMatch(/No TypeSafe API key/)
    await h.api.runs.resolveApproval(runId, 'fix', { action: 'reject' })
    await h.finished(runId)
    expect(((await h.api.runs.get(runId)) as Run).stepRuns.find((s) => s.path === 'fix')?.status).toBe('skipped')
    expect(ts.requests).toHaveLength(0)
  })

  it('a doctor row appears only while it is switched on', async () => {
    const ts = await fakeTypesafe()
    const h = await harness()
    expect((await h.api.app.doctor()).some((c) => c.id === 'typesafe')).toBe(false)
    await connect(h, { typesafe: ts.url })
    expect((await h.api.app.doctor()).find((c) => c.id === 'typesafe')).toMatchObject({ label: 'TypeSafe', status: 'ok' })
  })
})

describe('judged conditions in shared workflows', () => {
  it('survive export and import: they only ask, they grant nothing', async () => {
    const h = await harness()
    const factory = await reviewAndFix(h, (await fakeModel()).url)
    const withStop: Factory = { ...factory, steps: [{ ...factory.steps[0]!, id: 'loop', kind: 'loop', maxIterations: 3, stopWhenJudged: { question: 'Is it done?', yesAbove: 0.8, noBelow: 0.1 }, steps: [factory.steps[1]!] }] }
    const imported = importFactory(exportFactory(withStop))
    expect(imported.steps[0]?.stopWhenJudged).toEqual({ question: 'Is it done?', yesAbove: 0.8, noBelow: 0.1 })
    expect(imported.steps[0]?.steps?.[0]?.when).toMatchObject({ op: 'judged', question: QUESTION })
  })
})
