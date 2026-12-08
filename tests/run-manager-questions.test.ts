import { describe, expect, it } from 'vitest'
import type { RunEvent } from '../src/shared/domain'
import { RunManager, type RunManagerDeps } from '../src/core/engine/run-manager'
import { RunStore } from '../src/core/store/stores'
import { factory, scripted, step } from './engine-helpers'
import { tempDir } from './helpers'

const QUESTIONS = '```questions\n[{"id":"where","question":"Where?","options":["here","there"],"recommended":0}]\n```'

async function setup(steps = [step({ id: 'grill', prompt: 'p', askQuestions: true })], asked = QUESTIONS) {
  const runs = new RunStore(await tempDir('aif-rmq-'))
  const f = factory(steps)
  const provider = scripted((_req, n) => (n === 1 ? asked : 'done'))
  const events: RunEvent[] = []
  const deps: RunManagerDeps = {
    runs,
    getFactory: async () => f,
    resolveProvider: async (sel) => ({ provider, providerId: 'fake', providerName: 'Fake', model: sel.model }),
    buildFiles: async () => '',
    buildMemory: async () => '',
    buildDiff: async () => '',
    buildItem: async () => '',
    resolveOrigin: async () => {
      throw new Error('not used')
    },
    runCommand: async () => ({ exitCode: 0, output: '', timedOut: false }),
    remember: async () => 'mem',
    maxRunsKept: async () => 0,
    publish: (event: RunEvent) => void events.push(event)
  }
  const manager = new RunManager(deps)
  const { runId } = await manager.start({ factoryId: f.id, input: 'x' })
  const waitFor = async (predicate: () => boolean): Promise<void> => {
    for (let i = 0; i < 200 && !predicate(); i++) await new Promise((r) => setTimeout(r, 10))
    expect(predicate()).toBe(true)
  }
  return { manager, runId, events, provider, waitFor }
}

describe('answering a step’s questions through the run manager', () => {
  it('refuses answers that do not fit and keeps the gate open, then accepts a good one', async () => {
    const { manager, runId, events, provider, waitFor } = await setup()
    await waitFor(() => events.some((e) => e.type === 'approval.requested'))
    const requested = events.find((e) => e.type === 'approval.requested')
    if (requested?.type !== 'approval.requested') throw new Error('no gate')
    expect(requested.step.questions?.[0]?.id).toBe('where')

    expect(() => manager.resolveApproval(runId, 'grill', { action: 'answer', answers: [{ id: 'where', option: 3 }] })).toThrow(/does not exist/)
    expect(() => manager.resolveApproval(runId, 'grill', { action: 'answer', answers: [{ id: 'nope', option: 0 }] })).toThrow()
    expect(() => manager.resolveApproval(runId, 'grill', { action: 'answer', answers: [{ id: 'where', other: 'x'.repeat(5000) }] })).toThrow(/expected form/)
    expect(manager.isActive(runId)).toBe(true)

    manager.resolveApproval(runId, 'grill', { action: 'answer', answers: [{ id: 'where', option: 1 }] })
    const run = await manager.wait(runId)
    expect(run?.status).toBe('succeeded')
    expect(provider.requests[1]?.prompt).toContain('Answer: there')
    expect(events.some((e) => e.type === 'questions.answered')).toBe(true)
  })

  it('refuses an answer to a question the earlier answers rule out', async () => {
    const conditional =
      '```questions\n[{"id":"fw","question":"Framework?","options":["React","Vue"],"recommended":0},' +
      '{"id":"react-ui","question":"React library?","options":["a","b"],"when":{"fw":[0]}},' +
      '{"id":"vue-ui","question":"Vue library?","options":["c","d"],"when":{"fw":[1]}}]\n```'
    const { manager, runId, events, provider, waitFor } = await setup(undefined, conditional)
    await waitFor(() => events.some((e) => e.type === 'approval.requested'))
    const answer = (answers: { id: string; option: number }[]) => () => manager.resolveApproval(runId, 'grill', { action: 'answer', answers })
    expect(answer([{ id: 'fw', option: 1 }, { id: 'react-ui', option: 0 }])).toThrow(/does not apply/)
    expect(answer([{ id: 'fw', option: 1 }])).toThrow(/needs an answer/)
    expect(manager.isActive(runId)).toBe(true)
    answer([{ id: 'fw', option: 1 }, { id: 'vue-ui', option: 1 }])()
    expect((await manager.wait(runId))?.status).toBe('succeeded')
    expect(provider.requests[1]?.prompt).toContain('Answer: d')
  })

  it('refuses answers for a gate that asked no questions', async () => {
    const { manager, runId, events, waitFor } = await setup([step({ id: 'plain', prompt: 'p', gate: 'before' })])
    await waitFor(() => events.some((e) => e.type === 'approval.requested'))
    expect(() => manager.resolveApproval(runId, 'plain', { action: 'answer', answers: [{ id: 'where', option: 0 }] })).toThrow(/not asking questions/)
    manager.resolveApproval(runId, 'plain', { action: 'approve' })
    await manager.wait(runId)
  })
})
