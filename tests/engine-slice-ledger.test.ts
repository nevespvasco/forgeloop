import { describe, expect, it } from 'vitest'
import type { Run, Step } from '../src/shared/domain'
import { executeRun, type EngineHost } from '../src/core/engine/engine'
import { SLICE_RETRIES, SLICE_SPARE_PASSES } from '../src/shared/slices'
import { factory, host, run, scripted, step, type EngineEvent } from './engine-helpers'
import { tempDir } from './helpers'

/** ADR-0133: the engine keeps the ledger of a slice loop; each pass builds one slice and reads short notes, not the last pass's files. */

const go = (r: Run, h: EngineHost, extra: Partial<Parameters<typeof executeRun>[0]> = {}) =>
  executeRun({ run: r, host: h, signal: new AbortController().signal, retryDelayMs: 1, ...extra })

const PLAN = JSON.stringify([
  { title: 'Scaffold', delivers: 'the shell', doneWhen: 'it builds' },
  { title: 'Search', delivers: 'a search box', doneWhen: 'tests pass' },
  { title: 'Queue {{input}}', delivers: 'a queue', doneWhen: 'tests pass' }
])

const SLICE_PROMPT = [
  'Slice {{each.index}} of {{each.total}}:',
  '{{each}}',
  'Built: {{each.done}}',
  'To come: {{each.todo}}',
  'Notes: {{steps.slice.notes}}',
  'Tests: {{steps.check.output}}'
].join('\n')

async function sliceFactory(loop: Partial<Step> = {}): Promise<ReturnType<typeof factory>> {
  const projectPath = await tempDir('aif-slices-')
  return factory(
    [
      step({ id: 'slices', prompt: 'cut it', kind: 'plan' }),
      {
        ...step({ id: 'build', prompt: '' }),
        kind: 'loop',
        maxIterations: 6,
        stopWhen: 'SLICES-COMPLETE',
        itemsFrom: 'slices',
        steps: [step({ id: 'slice', prompt: SLICE_PROMPT, kind: 'generate' }), { ...step({ id: 'check', prompt: '' }), kind: 'command', command: 'npm test', allowFailure: true }],
        ...loop
      }
    ],
    { trustCommands: true, context: { projectPath, include: [], exclude: [], maxBytes: 60_000, includeTree: false } }
  )
}

/** What the model answers: the plan with `plan`, and every slice pass with a file, notes and the old stop text. */
function answer(prompt: string, plan = PLAN): string {
  if (prompt === 'cut it') return plan
  const n = /Slice (\d+) of/.exec(prompt)?.[1] ?? '?'
  return `Built slice ${n}.\n\n\`\`\`ts file=src/s${n}.ts\nexport const BIG_FILE_${n} = 1\n\`\`\`\n\nNotes for the next slice:\n- slice ${n} is in src/s${n}.ts\n\nDone so far:\n${n}. done\n\nSLICES-COMPLETE`
}

const model = (plan = PLAN) => scripted((req) => answer(req.prompt, plan))

/** The checks pass or fail by call, counting from 1. */
const checks = (passes: (call: number) => boolean): Pick<EngineHost, 'runCommand'> => {
  let call = 0
  return { runCommand: async () => ({ exitCode: passes(++call) ? 0 : 1, output: 'tests ran', timedOut: false }) }
}

const slicePrompts = (provider: ReturnType<typeof model>) => provider.requests.map((r) => r.prompt).filter((p) => p.startsWith('Slice'))

describe('a slice loop with a ledger', () => {
  it('builds one slice per pass from the plan, then stops because every slice is built', async () => {
    const provider = model()
    const { h, events } = host(provider, checks(() => true))
    const r = run(await sliceFactory())
    await go(r, h)
    expect(r.status).toBe('succeeded')
    const prompts = slicePrompts(provider)
    expect(prompts).toHaveLength(3)
    expect(prompts[0]).toContain('Slice 1 of 3:\nScaffold\nDelivers: the shell\nDone when: it builds')
    expect(prompts[0]).toContain('Built: (none yet)')
    expect(prompts[0]).toContain('To come: 2. Search\n3. Queue {{input}}')
    expect(prompts[1]).toContain('Built: 1. Scaffold')
    // The next pass gets the notes, not the files of the last.
    expect(prompts[1]).toContain('- slice 1 is in src/s1.ts')
    expect(prompts[1]).not.toContain('BIG_FILE_1')
    // A slice that looks like a template stays text: rendering is a single pass.
    expect(prompts[2]).toContain('Queue {{input}}')
    const loop = r.stepRuns.find((s) => s.path === 'build')
    expect(loop?.loopEnd).toEqual({ reason: 'items', iterations: 3 })
    expect(loop?.ledger).toMatchObject({ done: [0, 1, 2], failedChecks: [], attempts: [1, 1, 1] })
    expect(events.filter((e) => e.type === 'step.ledger')).toHaveLength(4)
  })

  it('does not stop on the stop text while slices are left', async () => {
    const provider = model()
    const { h } = host(provider, checks(() => true))
    const r = run(await sliceFactory())
    await go(r, h)
    // Every answer ends with SLICES-COMPLETE, yet all three slices were built.
    expect(slicePrompts(provider)).toHaveLength(3)
  })

  it('builds a slice again when the checks fail, then moves on and keeps the failure on the ledger', async () => {
    const provider = model()
    // Slice 1 fails both its passes; everything after passes.
    const { h } = host(provider, checks((call) => call > 1 + SLICE_RETRIES))
    const r = run(await sliceFactory())
    await go(r, h)
    const prompts = slicePrompts(provider)
    expect(prompts.map((p) => /Slice (\d+) of/.exec(p)?.[1])).toEqual(['1', '1', '2', '3'])
    expect(prompts[1]).toContain('Tests: tests ran')
    expect(prompts[2]).toContain("1. Scaffold (the project's checks still failed after it)")
    const loop = r.stepRuns.find((s) => s.path === 'build')
    expect(loop?.ledger).toMatchObject({ done: [0, 1, 2], failedChecks: [0], attempts: [2, 1, 1] })
    expect(loop?.loopEnd?.reason).toBe('items')
  })

  it('never runs more than one pass per slice and a few spare, when the project fails whatever is done', async () => {
    const provider = model()
    const { h } = host(provider, checks(() => false))
    const r = run(await sliceFactory())
    await go(r, h)
    expect(slicePrompts(provider).length).toBeLessThanOrEqual(3 + SLICE_SPARE_PASSES)
    const loop = r.stepRuns.find((s) => s.path === 'build')
    expect(loop?.ledger?.failedChecks).toEqual([0, 1, 2])
    expect(r.status).toBe('succeeded')
  })

  it('runs as before when the plan cannot be read: the stop text ends it', async () => {
    const provider = model('Build it all at once.')
    const { h, events } = host(provider, checks(() => true))
    const r = run(await sliceFactory())
    await go(r, h)
    expect(slicePrompts(provider)).toHaveLength(1)
    const loop = r.stepRuns.find((s) => s.path === 'build')
    expect(loop?.ledger).toBeUndefined()
    expect(loop?.loopEnd?.reason).toBe('stop-text')
    expect(events.some((e) => e.type === 'step.ledger')).toBe(false)
  })

  it('rebuilds the ledger from the passes a resume copies, and goes on at the next slice', async () => {
    // The run is cancelled while slice 3 is being built: slices 1 and 2 finished.
    const controller = new AbortController()
    const first = scripted((req) => {
      if (!req.prompt.startsWith('Slice 3')) return answer(req.prompt)
      controller.abort()
      return new Error('cancelled')
    })
    const earlier = run(await sliceFactory())
    await executeRun({ run: earlier, host: host(first, checks(() => true)).h, signal: controller.signal, retryDelayMs: 1 })
    expect(earlier.status).toBe('cancelled')
    expect(earlier.stepRuns.find((s) => s.path === 'build')?.ledger?.done).toEqual([0, 1])

    const second = model()
    const next = run(await sliceFactory())
    await go(next, host(second, checks(() => true)).h, { seed: earlier.stepRuns })
    const prompts = slicePrompts(second)
    // Slices 1 and 2 were copied, not asked again; this run built slice 3 only.
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).toContain('Slice 3 of 3')
    expect(prompts[0]).toContain('Built: 1. Scaffold\n2. Search')
    expect(next.stepRuns.find((s) => s.path === 'build')?.ledger?.done).toEqual([0, 1, 2])
    expect(next.stepRuns.find((s) => s.path === 'build')?.loopEnd?.reason).toBe('items')
  })

  it('records the ledger as events, so the audit trail shows each slice being built', async () => {
    const { h, events } = host(model(), checks(() => true))
    await go(run(await sliceFactory()), h)
    const ledgers = events.flatMap((e) => (e.type === 'step.ledger' ? [(e as Extract<EngineEvent, { type: 'step.ledger' }>).ledger.done.length] : []))
    expect(ledgers).toEqual([0, 1, 2, 3])
  })
})
