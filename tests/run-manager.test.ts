import { describe, expect, it } from 'vitest'
import type { Run, RunEvent } from '../src/shared/domain'
import { RunManager, type RunManagerDeps } from '../src/core/engine/run-manager'
import { RunStore } from '../src/core/store/stores'
import { factory, scripted, step } from './engine-helpers'
import { tempDir } from './helpers'

/** A store whose snapshot writes are slow, like a busy CI disk. */
class SlowRunStore extends RunStore {
  override async save(run: Run): Promise<void> {
    await new Promise((r) => setTimeout(r, 60))
    await super.save(run)
  }
}

describe('RunManager ordering', () => {
  it('has saved the final run and left the active set by the time run.finished is published', async () => {
    const runs = new SlowRunStore(await tempDir('aif-rm-'))
    const f = factory([step({ id: 'a', prompt: 'do {{input}}' }), step({ id: 'b', prompt: 'again' })])
    const provider = scripted((_req, call) => (call === 2 ? new Error('boom') : 'ok'))
    const seen: Array<{ event: RunEvent; stored?: Run | null; active: boolean }> = []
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
      dailyBudgetUsd: async () => undefined,
      runCommand: async () => ({ exitCode: 0, output: '', timedOut: false }),
      remember: async () => 'mem',
      maxRunsKept: async () => 0,
      publish: (event: RunEvent) => {
        if (event.type !== 'run.finished') return
        // Read straight away, exactly as a UI reacting to the event would.
        void runs.get(event.runId).then((stored) => seen.push({ event, stored, active: manager.isActive(event.runId) }))
      }
    }
    const manager = new RunManager(deps)

    const { runId } = await manager.start({ factoryId: f.id, input: 'x' })
    await manager.wait(runId)
    await new Promise((r) => setTimeout(r, 150))

    expect(seen).toHaveLength(1)
    expect(seen[0]?.stored).toMatchObject({ status: 'failed', error: expect.stringContaining('boom') })
    expect(seen[0]?.stored?.finishedAt).toBeTypeOf('number')
    expect(seen[0]?.active).toBe(false)
  })
})
