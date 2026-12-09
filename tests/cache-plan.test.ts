import { describe, expect, it } from 'vitest'
import { executeRun } from '../src/core/engine/engine'
import { cacheKey, planSlots, readsAhead, stablePrefix, type LookAhead } from '../src/core/engine/cache-plan'
import type { Chunk, GenerateRequest, ModelProvider } from '../src/core/providers/types'
import { factory, host, run, step } from './engine-helpers'

const S = (id: string, extra: Record<string, unknown> = {}) => step({ id, prompt: 'Project:\n{{files}}\n\nDo {{input}} with {{previous}}', system: 'sys', ...extra })

describe('stablePrefix and cacheKey', () => {
  it('cuts the prompt at the first variable that changes during a run', () => {
    expect(stablePrefix('A {{files}} B {{previous}} C')).toEqual({ template: 'A {{files}} B ', hasBlock: true })
    expect(stablePrefix('Task {{input}} then {{steps.plan.output}}')).toEqual({ template: 'Task {{input}} then ', hasBlock: false })
    expect(stablePrefix('{{previous}} {{files}}')).toEqual({ template: '', hasBlock: false })
    expect(stablePrefix('plain')).toEqual({ template: 'plain', hasBlock: false })
  })

  it('gives two steps the same key only when system, skills and the start of the prompt agree', () => {
    const a = cacheKey(S('a'), undefined)
    expect(a).toBeDefined()
    expect(cacheKey(S('b'), undefined)).toBe(a)
    expect(cacheKey(S('b', { system: 'other' }), undefined)).not.toBe(a)
    expect(cacheKey(S('b', { prompt: 'Different:\n{{files}} {{previous}}' }), undefined)).not.toBe(a)
    expect(cacheKey(S('b', { askQuestions: true }), undefined)).not.toBe(a)
    expect(cacheKey(S('b', { skills: ['x'] }), undefined)).not.toBe(a)
  })

  it('has nothing to cache without a large block or skills, or with a system that changes', () => {
    expect(cacheKey(step({ id: 'x', prompt: 'short {{input}}', system: 's' }), undefined)).toBeUndefined()
    expect(cacheKey(S('x', { system: 'uses {{previous}}' }), undefined)).toBeUndefined()
    expect(cacheKey(step({ id: 'x', prompt: 'short', system: 's' }), ['skill'])).toBeDefined()
  })
})

describe('planSlots', () => {
  it('unrolls loops to their pass limit and marks escalated passes and parallel children', () => {
    const slots = planSlots([
      S('a'),
      step({ id: 'loop', prompt: '', kind: 'loop', maxIterations: 3, escalateAfter: 1, steps: [S('fix')] }),
      step({ id: 'par', prompt: '', kind: 'parallel', steps: [S('r1'), S('r2')] })
    ])
    expect(slots.map((s) => s.path)).toEqual(['a', 'loop', 'loop#1/fix', 'loop#2/fix', 'loop#3/fix', 'par', 'par/r1', 'par/r2'])
    expect(slots.filter((s) => s.escalate).map((s) => s.path)).toEqual(['loop#2/fix', 'loop#3/fix'])
    expect(slots.filter((s) => s.parallel).map((s) => s.path)).toEqual(['par/r1', 'par/r2'])
    expect(planSlots([S('a', { disabled: true }), S('b')]).map((s) => s.path)).toEqual(['b'])
  })
})

describe('readsAhead: a cache write is worth it only when the same model reads the start again', () => {
  const look = (steps: ReturnType<typeof S>[], extra: Partial<LookAhead> = {}, models: Record<string, string> = {}): LookAhead => ({
    slots: planSlots(steps),
    attended: true,
    trustCommands: false,
    factorySkills: undefined,
    modelOf: async (slot) => models[slot.path] ?? 'm1',
    ...extra
  })

  it('yes: a later step has the same start and the same model', async () => {
    expect(await readsAhead('a', 'm1', look([S('a'), S('b')]))).toBe(true)
  })
  it('no: the last reader has nothing after it', async () => {
    expect(await readsAhead('b', 'm1', look([S('a'), S('b')]))).toBe(false)
  })
  it('no: the later step would use a different model (caches are per model)', async () => {
    expect(await readsAhead('a', 'm1', look([S('a'), S('b')], {}, { b: 'm2' }))).toBe(false)
  })
  it('no: the later step starts differently', async () => {
    expect(await readsAhead('a', 'm1', look([S('a'), S('b', { prompt: 'Other:\n{{files}} {{previous}}' })]))).toBe(false)
  })
  it('no: a person may hold the run up between the two (a gate after the step, or one in between)', async () => {
    expect(await readsAhead('a', 'm1', look([S('a', { gate: 'after' }), S('b')]))).toBe(false)
    expect(await readsAhead('a', 'm1', look([S('a'), S('mid', { prompt: 'nothing', gate: 'before' }), S('b')]))).toBe(false)
    expect(await readsAhead('a', 'm1', look([S('a'), step({ id: 'cmd', prompt: '', kind: 'command', command: 'x' }), S('b')]))).toBe(false)
  })
  it('yes again when nobody is there to wait for, or commands are trusted', async () => {
    expect(await readsAhead('a', 'm1', look([S('a', { gate: 'after' }), S('b')], { attended: false }))).toBe(true)
    expect(await readsAhead('a', 'm1', look([S('a'), step({ id: 'cmd', prompt: '', kind: 'command', command: 'x' }), S('b')], { trustCommands: true }))).toBe(true)
  })
  it('a loop pass reads what the next pass will, unless escalation changes the model', async () => {
    const steps = [step({ id: 'loop', prompt: '', kind: 'loop', maxIterations: 3, escalateAfter: 1, steps: [S('fix')] })]
    expect(await readsAhead('loop#1/fix', 'm1', look(steps))).toBe(true)
    expect(await readsAhead('loop#1/fix', 'm1', look(steps, {}, { 'loop#2/fix': 'strong', 'loop#3/fix': 'strong' }))).toBe(false)
    expect(await readsAhead('loop#3/fix', 'm1', look(steps))).toBe(false)
  })
  it('no for parallel children: siblings start together, nobody can read what another is still writing', async () => {
    const steps = [step({ id: 'par', prompt: '', kind: 'parallel', steps: [S('r1'), S('r2')] })]
    expect(await readsAhead('par/r1', 'm1', look(steps))).toBe(false)
  })
})

// The engine asks a provider that takes cache hints, and only when a later call reads the same start on the same model.
function cachingProvider(): ModelProvider & { requests: GenerateRequest[] } {
  const requests: GenerateRequest[] = []
  return {
    id: 'fake', name: 'Fake', supportsPromptCache: true, requests,
    async *generate(req): AsyncGenerator<Chunk> {
      requests.push(req)
      yield { type: 'text', text: 'ok' }
      yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 1 } }
    }
  }
}

describe('the engine and cache hints', () => {
  const go = async (steps: ReturnType<typeof S>[], hostExtra = {}) => {
    const provider = cachingProvider()
    const { h } = host(provider, hostExtra)
    const r = run(factory(steps))
    await executeRun({ run: r, host: h, signal: new AbortController().signal, retryDelayMs: 1 })
    return { r, provider }
  }

  it('marks the stable start of the first of two steps that share it, and not the last', async () => {
    const { r, provider } = await go([S('a'), S('b')])
    expect(r.status).toBe('succeeded')
    const [first, second] = provider.requests
    // The run's task is stable too, so the cached start runs up to the first output of another step.
    const stable = 'Project:\nFILES\n\nDo task with '
    expect(first?.cache).toEqual({ promptChars: stable.length })
    expect(first?.prompt.startsWith(stable)).toBe(true)
    expect(second?.cache).toBeUndefined()
  })

  it('sends no hint when the later step would be read on another model', async () => {
    const { provider } = await go([S('a'), S('b', { model: 'other' })])
    expect(provider.requests.every((q) => q.cache === undefined)).toBe(true)
  })

  it('sends no hint to a provider that does not take them', async () => {
    const plain = cachingProvider() as ModelProvider & { requests: GenerateRequest[]; supportsPromptCache?: boolean }
    plain.supportsPromptCache = false
    const { h } = host(plain)
    await executeRun({ run: run(factory([S('a'), S('b')])), host: h, signal: new AbortController().signal, retryDelayMs: 1 })
    expect(plain.requests.every((q) => q.cache === undefined)).toBe(true)
  })
})
