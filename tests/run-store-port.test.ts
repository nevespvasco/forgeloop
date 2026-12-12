import { describe, expect, it } from 'vitest'
import type { Run, RunEvent } from '../src/shared/domain'
import { RunManager, type RunManagerDeps } from '../src/core/engine/run-manager'
import { RunStore } from '../src/core/store/stores'
import { MemoryRunStore } from '../src/core/store/memory-run-store'
import type { RunStorePort } from '../src/core/store/run-store-port'
import { factory, scripted, step } from './engine-helpers'
import { tempDir } from './helpers'

// The folder-based store and the in-memory one are held to the same behaviour: the run manager runs on either.
const adapters: Array<[string, () => Promise<RunStorePort>]> = [
  ['RunStore', async () => new RunStore(await tempDir('aif-rsp-'))],
  ['MemoryRunStore', async () => new MemoryRunStore()]
]

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])

function deps(runs: RunStorePort, scriptedProvider: ReturnType<typeof scripted>, f: ReturnType<typeof factory>, extra: Partial<RunManagerDeps> = {}): RunManagerDeps {
  return {
    runs,
    getFactory: async () => f,
    resolveProvider: async (sel) => ({ provider: scriptedProvider, providerId: 'fake', providerName: 'Fake', model: sel.model }),
    buildFiles: async () => '',
    buildMemory: async () => '',
    buildDiff: async () => '',
    buildItem: async () => '',
    resolveOrigin: async () => { throw new Error('not used') },
    runCommand: async () => ({ exitCode: 0, output: '', timedOut: false }),
    remember: async () => 'mem',
    maxRunsKept: async () => 0,
    publish: () => undefined,
    ...extra
  }
}

describe.each(adapters)('%s as a run store', (_name, make) => {
  it('keeps events gap-free, drops deltas from the trail and lists newest first', async () => {
    const store = await make()
    const a = await store.append('r1', { type: 'step.delta', path: 'a', text: 'x' } as never)
    const b = await store.append('r1', { type: 'run.finished', status: 'succeeded' } as never)
    const c = await store.append('r1', { type: 'step.delta', path: 'a', text: 'y' } as never)
    const d = await store.append('r1', { type: 'run.finished', status: 'succeeded' } as never)
    expect([a.seq, b.seq, c.seq, d.seq]).toEqual([0, 1, 1, 2])
    expect((await store.events('r1')).map((e: RunEvent) => e.seq)).toEqual([1, 2])
  })

  it('stores a screenshot only when it is a PNG and reads it back', async () => {
    const store = await make()
    await store.saveScreenshot('r1', 'one.png', PNG)
    expect(Array.from((await store.readScreenshot('r1', 'one.png')) ?? [])).toEqual(Array.from(PNG))
    expect(await store.readScreenshot('r1', 'none.png')).toBeNull()
    await expect(store.saveScreenshot('r1', 'bad.png', new Uint8Array([1, 2, 3]))).rejects.toThrow()
  })

  it('runs a factory through the manager, then archives, resumes and deletes', async () => {
    const store = await make()
    const f = factory([step({ id: 'a', prompt: 'do {{input}}' }), step({ id: 'b', prompt: 'again' })])
    const provider = scripted((_req, call) => (call === 2 ? new Error('boom') : 'ok'))
    const manager = new RunManager(deps(store, provider, f))
    const { runId } = await manager.start({ factoryId: f.id, input: 'x' })
    await manager.wait(runId)
    const failed = (await store.get(runId)) as Run
    expect(failed.status).toBe('failed')
    expect((await store.list()).map((s) => s.id)).toEqual([runId])

    const resumed = await manager.resume(runId)
    await manager.wait(resumed.runId)
    const second = (await store.get(resumed.runId)) as Run
    expect(second.status).toBe('succeeded')
    expect(second.resumedFrom).toBe(runId)

    expect(await store.setArchived(runId, 5)).toBe(true)
    expect((await store.list()).find((s) => s.id === runId)?.archivedAt).toBe(5)
    await store.delete(runId)
    expect(await store.get(runId)).toBeNull()
  })
})
