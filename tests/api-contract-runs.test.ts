import { describe, expect, it, vi } from 'vitest'
import type { FactoryApi } from '../src/shared/api'
import { FactorySchema, newId, type Factory, type Run, type RunEvent, type Step } from '../src/shared/domain'
import { fakeModel, harness } from './service-harness'
import { testProject } from './helpers'

// The mock uses `window.setTimeout` for latency; the node test environment has no window.
vi.stubGlobal('window', { setTimeout: globalThis.setTimeout.bind(globalThis), clearTimeout: globalThis.clearTimeout.bind(globalThis), location: { search: '?fresh=1' } })
const { createMockApi } = await import('../src/renderer/src/api/mock')

type Api = Pick<FactoryApi, 'runs' | 'factories' | 'projects' | 'providers' | 'settings' | 'scores'>

/**
 * Run lifecycle, asked of both adapters of `FactoryApi.runs`: the real services (`createAppServices` → `RunManager` → engine)
 * and the renderer's mock (`npm run dev:ui`). The real engine is the truth; when the two disagree, the mock is wrong.
 *
 * What is NOT compared on purpose: model text, timing, token counts, ids and error wording. The mock writes canned text and the
 * real side uses a fake model, so only what does not depend on the words is asserted: statuses, step paths, the order of events.
 * Scenarios whose outcome depends on the words (for-each lists, question rounds, judged conditions, reject-and-retry feedback)
 * are not here; they are covered by the engine tests and by `renderer-mock-*`.
 */
interface Side {
  api: Api
  /** The events the run has produced so far. */
  events(runId: string): Promise<RunEvent[]>
}

const adapters: Record<string, () => Promise<Side>> = {
  core: async () => {
    const model = await fakeModel(() => 'ok')
    const h = await harness()
    const ollama = (await h.api.providers.list()).find((p) => p.id === 'ollama')!
    await h.api.providers.save({ ...ollama, baseUrl: model.url, enabled: true, defaultModel: 'local' })
    return { api: h.api, events: (id) => h.api.runs.events(id) }
  },
  mock: async () => {
    const api = createMockApi()
    return { api, events: (id) => api.runs.events(id) }
  }
}

const step = (s: Partial<Step> & Pick<Step, 'id'>): Step => ({
  title: s.id, kind: 'custom', prompt: 'do {{input}}', system: '', gate: 'none', remember: false, disabled: false, ...s
})

const until = async <T>(read: () => Promise<T | undefined>, what: string): Promise<T> => {
  const deadline = Date.now() + 10_000
  for (;;) {
    const value = await read()
    if (value !== undefined) return value
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 10))
  }
}

describe.each(Object.keys(adapters))('runs: %s adapter', (adapter) => {
  async function setup(steps: Step[], extra: Partial<Factory> = {}) {
    const side = await (adapters[adapter] as () => Promise<Side>)()
    const { api } = side
    const projectId = await testProject(api)
    const factory = await api.factories.save(
      FactorySchema.parse({ id: newId('fac'), name: 'Runs', projectId, providerId: 'ollama', createdAt: 1, updatedAt: 1, steps, ...extra })
    )
    const types = async (runId: string) => (await side.events(runId)).map((e) => e.type)
    /** Resolves with the run once it has ended. */
    const finish = (runId: string): Promise<Run> =>
      until(async () => {
        const run = (await api.runs.get(runId)) as Run | undefined
        return run && run.status !== 'running' && run.status !== 'awaiting-approval' ? run : undefined
      }, `run ${runId} to end`)
    /** Resolves with the path of the nth approval request, once it is waiting. */
    const asked = (runId: string, n = 1): Promise<string> =>
      until(async () => {
        const requests = (await side.events(runId)).filter((e) => e.type === 'approval.requested')
        const resolved = (await side.events(runId)).filter((e) => e.type === 'approval.resolved')
        const open = requests.length > resolved.length && requests.length >= n
        return open ? (requests[n - 1] as Extract<RunEvent, { type: 'approval.requested' }>).path : undefined
      }, `approval ${n} of ${runId}`)
    /**
     * Resolves the nth approval once it is really waiting. The engine records `approval.requested` a moment before the run
     * registers the pending gate, so the event log alone is not enough: retry only while nothing is pending yet.
     */
    const answer = async (runId: string, n: number, decision: Parameters<Api['runs']['resolveApproval']>[2]): Promise<void> => {
      const path = await asked(runId, n)
      await until(async () => {
        try {
          await api.runs.resolveApproval(runId, path, decision)
          return true
        } catch (error) {
          if (/Nothing is waiting for approval/.test(error instanceof Error ? error.message : String(error))) return undefined
          throw error
        }
      }, `approval ${n} of ${runId} to be pending`)
    }
    const paths = (run: Run) => run.stepRuns.map((s) => `${s.path}:${s.status}`)
    return { ...side, factory, finish, asked, answer, types, paths, start: (input = 'task', extraStart: { requestId?: string } = {}) => api.runs.start({ factoryId: factory.id, input, ...extraStart }) }
  }

  it('refuses to start without a factory or without a task, and only accepts a plain request id', async () => {
    const { api, factory } = await setup([step({ id: 'work' })])
    await expect(api.runs.start({ factoryId: 'fac_nope', input: 'x' })).rejects.toThrow()
    await expect(api.runs.start({ factoryId: factory.id, input: '   ' })).rejects.toThrow()
    await expect(api.runs.start({ factoryId: factory.id, input: 'x', requestId: 'has space' })).rejects.toThrow()
  })

  it('returns the same run for the same request id', async () => {
    const { start, finish } = await setup([step({ id: 'work' })])
    const first = await start('task', { requestId: 'req-1' })
    const second = await start('task again', { requestId: 'req-1' })
    expect(second.runId).toBe(first.runId)
    await finish(first.runId)
  })

  it('runs the steps in order and ends with the same events', async () => {
    const { start, finish, paths, types } = await setup([step({ id: 'plan' }), step({ id: 'build' })])
    const { runId } = await start()
    const run = await finish(runId)
    expect(run.status).toBe('succeeded')
    expect(paths(run)).toEqual(['plan:succeeded', 'build:succeeded'])
    const kinds = (await types(runId)).filter((t) => t !== 'step.delta')
    expect(kinds).toEqual(['run.started', 'step.started', 'step.finished', 'step.started', 'step.finished', 'run.finished'])
  })

  it('waits at an after-gate and goes on when it is approved', async () => {
    const { api, start, finish, asked, answer, paths, types } = await setup([step({ id: 'work', gate: 'after' }), step({ id: 'next' })])
    const { runId } = await start()
    expect(await asked(runId)).toBe('work')
    expect((await api.runs.active()).map((r) => r.id)).toContain(runId)
    await answer(runId, 1, { action: 'approve' })
    const run = await finish(runId)
    expect(run.status).toBe('succeeded')
    expect(paths(run)).toEqual(['work:succeeded', 'next:succeeded'])
    expect((await types(runId)).filter((t) => t.startsWith('approval'))).toEqual(['approval.requested', 'approval.resolved'])
  })

  it('keeps a score record for a sampled run, and lists it by run (ADR-0147)', async () => {
    const scorers = [{ id: 'quality', name: 'Quality', rubric: 'Is it done?', labels: [{ value: 'good', score: 1 }, { value: 'bad', score: 0 }], passingScore: 0.5, sampling: 100 }]
    const { api, start, finish } = await setup([step({ id: 'work' })], { scorers })
    const { runId } = await start()
    expect((await finish(runId)).status).toBe('succeeded')
    const records = await until(async () => {
      const list = await api.scores.list({ runId })
      return list.length > 0 ? list : undefined
    }, `a score for ${runId}`)
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({ runId, scorerId: 'quality', scorerName: 'Quality' })
    expect(await api.scores.list({ runId: 'run_none' })).toEqual([])
  })

  it('takes only a choice that was offered at a gate with choices, and a route follows it (ADR-0144, ADR-0145)', async () => {
    const gateChoices = [{ value: 'approved', label: 'Approve' }, { value: 'revise', label: 'Send back' }]
    const route = { ...step({ id: 'again' }), kind: 'route' as const, prompt: '', routes: [{ to: 'work', when: { source: 'work', op: 'contains' as const, value: 'revise', of: 'gate' as const } }] }
    const { api, start, finish, asked, answer, paths } = await setup([step({ id: 'work', gate: 'after', gateChoices }), route, step({ id: 'next' })])
    const { runId } = await start()
    const path = await asked(runId)
    await expect(api.runs.resolveApproval(runId, path, { action: 'approve' })).rejects.toThrow(/Choose one of the answers offered/)
    await expect(api.runs.resolveApproval(runId, path, { action: 'approve', choice: 'whatever' })).rejects.toThrow(/Choose one of the answers offered/)
    await answer(runId, 1, { action: 'approve', choice: 'revise' })
    await answer(runId, 2, { action: 'approve', choice: 'approved' })
    const run = await finish(runId)
    expect(run.status).toBe('succeeded')
    expect(paths(run)).toEqual(['work:succeeded', 'again:succeeded', 'work@2:succeeded', 'again@2:succeeded', 'next:succeeded'])
    expect(run.stepRuns.map((s) => s.gateAnswer).filter(Boolean)).toEqual(['revise', 'approved'])
  })

  it('asks again when a gate is rejected with feedback and goes on once the retry is approved', async () => {
    const { api, start, finish, answer, types } = await setup([step({ id: 'work', gate: 'after' })])
    const { runId } = await start()
    await answer(runId, 1, { action: 'reject', reason: 'shorter please', retry: true })
    await answer(runId, 2, { action: 'approve' })
    const run = await finish(runId)
    expect(run.status).toBe('succeeded')
    expect((await types(runId)).filter((t) => t.startsWith('approval'))).toEqual(['approval.requested', 'approval.resolved', 'approval.requested', 'approval.resolved'])
  })

  it('cancels a run that waits at a gate, and cancelling a run nobody knows is a no-op', async () => {
    const { api, start, finish, asked } = await setup([step({ id: 'work', gate: 'before' })])
    const { runId } = await start()
    await asked(runId)
    await api.runs.cancel(runId)
    expect((await finish(runId)).status).toBe('cancelled')
    await expect(api.runs.cancel('run_unknown')).resolves.toBeUndefined()
  })

  it('stops a loop at its limit when the stop text never shows up', async () => {
    const { start, finish, paths } = await setup([step({ id: 'loop', kind: 'loop', prompt: '', maxIterations: 2, stopWhen: 'NEVER-APPEARS-ZZZ', steps: [step({ id: 'body' })] })])
    const { runId } = await start()
    const run = await finish(runId)
    expect(run.status).toBe('succeeded')
    expect(paths(run).filter((p) => p.startsWith('loop#'))).toEqual(['loop#1/body:succeeded', 'loop#2/body:succeeded'])
    expect(run.stepRuns.find((s) => s.path === 'loop')?.loopEnd?.reason).toBe('limit')
  })

  it('stops a loop as soon as the stop text appears', async () => {
    const { start, finish, paths } = await setup(
      [step({ id: 'loop', kind: 'loop', prompt: '', maxIterations: 3, stopWhen: 'exit code: 0', steps: [step({ id: 'check', kind: 'command', command: 'echo ok', prompt: '' })] })],
      { trustCommands: true }
    )
    const { runId } = await start()
    const run = await finish(runId)
    expect(run.status).toBe('succeeded')
    expect(paths(run).filter((p) => p.startsWith('loop#'))).toEqual(['loop#1/check:succeeded'])
    expect(run.stepRuns.find((s) => s.path === 'loop')?.loopEnd?.reason).toBe('stop-text')
  })

  it('asks before a command runs unless the factory trusts commands', async () => {
    const { api, start, finish, answer, types } = await setup([step({ id: 'cmd', kind: 'command', command: 'echo ok', prompt: '' })])
    const { runId } = await start()
    await answer(runId, 1, { action: 'approve' })
    expect((await finish(runId)).status).toBe('succeeded')
    expect((await types(runId)).filter((t) => t.startsWith('approval'))).toEqual(['approval.requested', 'approval.resolved'])
  })

  it('ends the run as cancelled when a command is declined', async () => {
    const { api, start, finish, answer } = await setup([step({ id: 'cmd', kind: 'command', command: 'echo ok', prompt: '' })])
    const { runId } = await start()
    await answer(runId, 1, { action: 'reject' })
    expect((await finish(runId)).status).toBe('cancelled')
  })

  it('skips a step whose condition is not met without failing the run', async () => {
    const { start, finish, paths } = await setup([step({ id: 'first' }), step({ id: 'second', when: { source: 'first', op: 'contains', value: 'NEVER-APPEARS-ZZZ' } })])
    const { runId } = await start()
    const run = await finish(runId)
    expect(run.status).toBe('succeeded')
    expect(paths(run)).toEqual(['first:succeeded', 'second:skipped'])
  })

  it('fails a run that goes over its token budget, and resume reuses the steps that finished', async () => {
    const { api, start, finish } = await setup([step({ id: 'one' }), step({ id: 'two' })], { budget: { maxTokens: 1 } })
    const { runId } = await start()
    const failed = await finish(runId)
    expect(failed.status).toBe('failed')
    const done = failed.stepRuns.filter((s) => s.status === 'succeeded').map((s) => s.path)
    // The run reads as failed a moment before the manager lets go of it: ask again until it can be resumed.
    const { runId: resumed } = await until(async () => {
      try {
        return await api.runs.resume(runId)
      } catch (error) {
        if (/Only a failed or cancelled run can be resumed/.test(error instanceof Error ? error.message : String(error))) return undefined
        throw error
      }
    }, `run ${runId} to be resumable`)
    const again = await finish(resumed)
    expect(again.resumedFrom).toBe(runId)
    for (const path of done) expect(again.stepRuns.find((s) => s.path === path)?.status).toBe('succeeded')
  })

  it('resumes a loop at the round after the last one that finished, keeping the earlier rounds as they were (ADR-0113)', async () => {
    const loop = step({ id: 'loop', kind: 'loop', prompt: '', maxIterations: 3, stopWhen: 'never-said', steps: [step({ id: 'x' })] })
    const { api, start, finish } = await setup([loop], { budget: { maxTokens: 1 } })
    const { runId } = await start()
    const failed = await finish(runId)
    expect(failed.status).toBe('failed')
    const first = failed.stepRuns.find((s) => s.path === 'loop#1/x')
    expect(first?.status).toBe('succeeded')

    // The run reads as failed a moment before the manager lets go of it: ask again until it can be resumed.
    const { runId: resumed } = await until(async () => {
      try {
        return await api.runs.resume(runId)
      } catch (error) {
        if (/Only a failed or cancelled run can be resumed/.test(error instanceof Error ? error.message : String(error))) return undefined
        throw error
      }
    }, `run ${runId} to be resumable`)
    const again = await finish(resumed)
    expect(again.resumedFrom).toBe(runId)
    // Round 1 is the very record of the first run, not a new one; the loop went on at round 2.
    expect(again.stepRuns.find((s) => s.path === 'loop#1/x')?.startedAt).toBe(first?.startedAt)
    expect(again.stepRuns.find((s) => s.path === 'loop#2/x')?.status).toBe('succeeded')
  })

  it('lists the run with its status and can archive and delete it', async () => {
    const { api, start, finish } = await setup([step({ id: 'work' })])
    const { runId } = await start()
    await finish(runId)
    // The run reads as finished a moment before the stored list does.
    await until(async () => ((await api.runs.list({})).find((r) => r.id === runId)?.status === 'succeeded' ? true : undefined), `run ${runId} to be listed as succeeded`)
    await api.runs.archive([runId], true)
    expect((await api.runs.list({})).some((r) => r.id === runId)).toBe(false)
    await api.runs.delete(runId)
    expect(await api.runs.get(runId)).toBeNull()
  })
})
