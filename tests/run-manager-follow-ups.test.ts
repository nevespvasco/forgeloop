import { describe, expect, it } from 'vitest'
import type { RunEvent } from '../src/shared/domain'
import { RunManager, type RunManagerDeps } from '../src/core/engine/run-manager'
import { RunStore } from '../src/core/store/stores'
import { followUpsOf } from '../src/shared/follow-ups'
import { factory, scripted, step } from './engine-helpers'
import { tempDir } from './helpers'

const ANSWER = 'Done.\n```followups\n[{"title":"Add a test","detail":"for the parser"},{"title":"Rename the helper","detail":""}]\n```'

async function setup() {
  const runs = new RunStore(await tempDir('aif-rmfu-'))
  const same = factory([step({ id: 'a', prompt: 'p', reportFollowUps: true })], { id: 'f1', projectId: 'p1' })
  const other = factory([step({ id: 'a', prompt: 'p' })], { id: 'f2', projectId: 'p2' })
  const events: RunEvent[] = []
  const provider = scripted(() => ANSWER)
  const deps: RunManagerDeps = {
    runs,
    getFactory: async (id) => (id === 'f1' ? same : id === 'f2' ? other : null),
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
  const { runId } = await manager.start({ factoryId: 'f1', input: 'the task' })
  await manager.wait(runId)
  const openCount = async (id: string): Promise<number | undefined> => (await runs.list()).find((r) => r.id === id)?.openFollowUps
  return { manager, runs, runId, events, openCount }
}

describe('follow-ups through the run manager (ADR-0084)', () => {
  it('counts the open follow-ups in the run’s summary', async () => {
    const { runId, openCount } = await setup()
    expect(await openCount(runId)).toBe(2)
  })

  it('starts a run from a follow-up, marks it on the source run and leaves the other one open', async () => {
    const { manager, runs, runId, events, openCount } = await setup()
    const { runId: next } = await manager.start({ factoryId: 'f1', input: 'Add a test: for the parser', followUpOf: { runId, followUpId: 'fu1' } })
    await manager.wait(next)

    const started = await runs.get(next)
    expect(started?.followUpOf).toEqual({ runId, followUpId: 'fu1' })
    expect(started?.trigger).toBe('manual')
    const source = await runs.get(runId)
    expect(followUpsOf(source as NonNullable<typeof source>).map((f) => [f.id, f.startedRunId])).toEqual([['fu1', next], ['fu2', undefined]])
    expect(await openCount(runId)).toBe(1)
    const marked = (await runs.events(runId)).filter((e) => e.type === 'follow-up.started')
    expect(marked).toMatchObject([{ followUpId: 'fu1', startedRunId: next }])
    expect(events.filter((e) => e.type === 'follow-up.started')).toHaveLength(1)
  })

  it('refuses a follow-up that is not there, is already taken, or belongs to another project', async () => {
    const { manager, runId } = await setup()
    const from = (id: string, followUpId: string, factoryId = 'f1') => manager.start({ factoryId, input: 'x', followUpOf: { runId: id, followUpId } })
    await expect(from(runId, 'fu9')).rejects.toThrow(/follow-up/i)
    await expect(from('run_missing', 'fu1')).rejects.toThrow(/not found/i)
    await expect(from(runId, 'fu1', 'f2')).rejects.toThrow(/another project/i)
    const { runId: next } = await manager.start({ factoryId: 'f1', input: 'x', followUpOf: { runId, followUpId: 'fu1' } })
    await manager.wait(next)
    await expect(from(runId, 'fu1')).rejects.toThrow(/already/i)
  })

  it('starts only one run when the same follow-up is started twice at once', async () => {
    const { manager, runId } = await setup()
    const start = () => manager.start({ factoryId: 'f1', input: 'x', followUpOf: { runId, followUpId: 'fu1' } })
    const results = await Promise.allSettled([start(), start()])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const ok = results.find((r) => r.status === 'fulfilled') as PromiseFulfilledResult<{ runId: string }>
    await manager.wait(ok.value.runId)
  })

  it('dismisses a follow-up: it stays on the run, leaves the open count and cannot start a run', async () => {
    const { manager, runs, runId, events, openCount } = await setup()
    await manager.dismissFollowUp(runId, 'fu2')
    await manager.dismissFollowUp(runId, 'fu2') // twice is the same as once
    const source = await runs.get(runId)
    const dismissed = followUpsOf(source as NonNullable<typeof source>).find((f) => f.id === 'fu2')
    expect(dismissed?.dismissedAt).toBeTypeOf('number')
    expect(await openCount(runId)).toBe(1)
    expect((await runs.events(runId)).filter((e) => e.type === 'follow-up.dismissed')).toHaveLength(1)
    expect(events.filter((e) => e.type === 'follow-up.dismissed')).toHaveLength(1)
    await expect(manager.start({ factoryId: 'f1', input: 'x', followUpOf: { runId, followUpId: 'fu2' } })).rejects.toThrow(/dismissed/i)
    await expect(manager.dismissFollowUp(runId, 'fu9')).rejects.toThrow(/follow-up/i)
  })

  it('does not dismiss a follow-up a run was already started from', async () => {
    const { manager, runId } = await setup()
    const { runId: next } = await manager.start({ factoryId: 'f1', input: 'x', followUpOf: { runId, followUpId: 'fu1' } })
    await manager.wait(next)
    await expect(manager.dismissFollowUp(runId, 'fu1')).rejects.toThrow(/already/i)
  })
})
