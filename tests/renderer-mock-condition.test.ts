import { describe, expect, it, vi } from 'vitest'
import type { RunEvent } from '../src/shared/domain'
import { FactorySchema, newId } from '../src/shared/domain'
import { testProject } from './helpers'

vi.stubGlobal('window', { setTimeout: globalThis.setTimeout.bind(globalThis), clearTimeout: globalThis.clearTimeout.bind(globalThis), location: { search: '?fresh=1' } })
const { createMockApi } = await import('../src/renderer/src/api/mock')

const step = (id: string, extra: Record<string, unknown> = {}) => ({ id, title: id, kind: 'custom', prompt: 'say hi', system: '', gate: 'none', remember: false, disabled: false, ...extra })

async function runWith(when: Record<string, unknown>): Promise<RunEvent[]> {
  const api = createMockApi()
  const projectId = await testProject(api)
  const factory = await api.factories.save(
    FactorySchema.parse({ id: newId('fac'), name: 'Conditions', projectId, steps: [step('first'), step('second', { when })], createdAt: 1, updatedAt: 1 })
  )
  const events: RunEvent[] = []
  const done = new Promise<void>((resolve) =>
    api.onRunEvent((e) => {
      events.push(e)
      if (e.type === 'run.finished') resolve()
    })
  )
  await api.runs.start({ factoryId: factory.id, input: 'task' })
  await done
  return events
}

describe('mock runs: a text condition behaves like the engine', () => {
  it('fails the step once, with the reason, when the pattern cannot be used', async () => {
    const events = await runWith({ source: 'previous', op: 'matches', value: '(' })
    const finished = events.filter((e) => e.type === 'step.finished' && e.step.stepId === 'second')
    expect(finished).toHaveLength(1)
    expect(finished[0]).toMatchObject({ step: { status: 'failed', error: expect.stringContaining('invalid') } })
    expect(events.at(-1)).toMatchObject({ type: 'run.finished', status: 'failed' })
  })

  it('skips the step, with the reason, when the named step has no output', async () => {
    const events = await runWith({ source: 'nope', op: 'contains', value: 'x' })
    const second = events.find((e) => e.type === 'step.finished' && e.step.stepId === 'second')
    expect(second).toMatchObject({ step: { status: 'skipped', skipReason: 'Condition not met: step "nope" has no output.' } })
    expect(events.at(-1)).toMatchObject({ type: 'run.finished', status: 'succeeded' })
  })
})
