import { describe, expect, it } from 'vitest'
import type { ApprovalDecision } from '../src/shared/api'
import type { RunEvent } from '../src/shared/domain'
import { createRun, executeRun, type EngineEvent } from '../src/core/engine/engine'
import { AppError } from '../src/core/errors'
import { AppRunConfigSchema, type Step } from '../src/shared/domain'
import { WebStartError, type WebHandle } from '../src/core/app-run/types'
import type { ModelProvider } from '../src/core/providers/types'
import { factory, host, run, scripted, step } from './engine-helpers'
import { tempDir } from './helpers'

describe('executeRun', () => {
  it('runs steps in order and threads outputs through templates', async () => {
    const provider = scripted((req) => (req.prompt.startsWith('A') ? 'alpha' : `got:${req.prompt}`))
    const f = factory([step({ id: 'a', prompt: 'A {{input}}' }), step({ id: 'b', prompt: 'B {{steps.a.output}} {{previous}} {{files}} {{memory}}' })])
    const r = run(f)
    const { h } = host(provider)
    await executeRun({ run: r, host: h, signal: new AbortController().signal })
    expect(r.status).toBe('succeeded')
    expect(r.stepRuns.map((s) => s.output)).toEqual(['alpha', 'got:B alpha alpha FILES MEMORY'])
    expect(r.usage).toEqual({ inputTokens: 20, outputTokens: 10 })
    expect(r.stepRuns[1]?.prompt).toBe('B alpha alpha FILES MEMORY')
  })

  it('does not compute files/memory unless referenced', async () => {
    let filesCalls = 0
    const provider = scripted(() => 'x')
    const { h } = host(provider, { buildFiles: async () => (filesCalls++, '') })
    const r = run(factory([step({ id: 'a', prompt: 'plain' })]))
    await executeRun({ run: r, host: h, signal: new AbortController().signal })
    expect(filesCalls).toBe(0)
  })

  it('fails the run at the failing step and marks later steps unreached', async () => {
    const provider = scripted((_r, n) => (n === 2 ? new AppError('boom', 'unknown') : 'ok'))
    const r = run(factory([step({ id: 'a', prompt: 'a' }), step({ id: 'b', prompt: 'b' }), step({ id: 'c', prompt: 'c' })]))
    await executeRun({ run: r, host: host(provider).h, signal: new AbortController().signal })
    expect(r.status).toBe('failed')
    expect(r.error).toBe('boom')
    expect(r.stepRuns.map((s) => s.status)).toEqual(['succeeded', 'failed'])
  })

  it('retries transient errors that happen before any output', async () => {
    const provider = scripted((_r, n) => (n < 3 ? new AppError('busy', 'overloaded', { retryable: true }) : 'fine'))
    const r = run(factory([step({ id: 'a', prompt: 'a' })]))
    await executeRun({ run: r, host: host(provider).h, signal: new AbortController().signal, retryDelayMs: 1 })
    expect(r.status).toBe('succeeded')
    expect(provider.requests).toHaveLength(3)
  })

  it('keeps at most the output limit for one model step and says so', async () => {
    const provider = scripted(() => 'abcdefghij'.repeat(10)) // 100 characters
    const r = run(factory([step({ id: 'a', prompt: 'a' })]))
    const deltas: string[] = []
    const { h } = host(provider, { emit: (e: EngineEvent) => void (e.type === 'step.delta' && deltas.push(e.text)) })
    await executeRun({ run: r, host: h, signal: new AbortController().signal, maxOutputChars: 40 })
    expect(r.status).toBe('succeeded')
    const output = r.stepRuns[0]!.output
    expect(output.startsWith('abcdefghij'.repeat(4))).toBe(true)
    expect(output).toContain('[Output truncated')
    expect(output.length).toBeLessThan(40 + 120)
    expect(deltas.join('')).toBe(output) // what the UI saw is what was stored
  })

  it('does not retry non-retryable errors', async () => {
    const provider = scripted(() => new AppError('bad key', 'auth'))
    const r = run(factory([step({ id: 'a', prompt: 'a' })]))
    await executeRun({ run: r, host: host(provider).h, signal: new AbortController().signal, retryDelayMs: 1 })
    expect(r.status).toBe('failed')
    expect(provider.requests).toHaveLength(1)
  })

  it('skips disabled steps and fails when nothing is enabled', async () => {
    const provider = scripted(() => 'x')
    const r = run(factory([step({ id: 'a', prompt: 'a', disabled: true }), step({ id: 'b', prompt: 'b' })]))
    await executeRun({ run: r, host: host(provider).h, signal: new AbortController().signal })
    expect(r.stepRuns.map((s) => s.status)).toEqual(['skipped', 'succeeded'])
    const none = run(factory([step({ id: 'a', prompt: 'a', disabled: true })]))
    await executeRun({ run: none, host: host(provider).h, signal: new AbortController().signal })
    expect(none.status).toBe('failed')
  })

  it('hands the step override, the step kind, the run override and the frozen tier tables to the resolver', async () => {
    const seen: unknown[] = []
    const provider = scripted(() => 'x')
    const { h } = host(provider, {
      resolveProvider: async (sel) => (seen.push(sel), { provider, providerId: 'x', providerName: 'X', source: { provider: 'step', model: 'step' } })
    })
    const r = run(factory([step({ id: 'a', kind: 'plan', prompt: 'a', providerId: 'p-step', model: 'm-step' }), step({ id: 'b', kind: 'generate', prompt: 'b' })]))
    r.providerTierModels = { x: { balanced: 'm-tier' } }
    await executeRun({ run: r, host: h, signal: new AbortController().signal, override: { providerId: 'p-run', model: 'm-run' } })
    expect(seen).toEqual([
      { providerId: 'p-step', model: 'm-step', kind: 'plan', override: { providerId: 'p-run', model: 'm-run' }, providerTierModels: { x: { balanced: 'm-tier' } } },
      { providerId: undefined, model: undefined, kind: 'generate', override: { providerId: 'p-run', model: 'm-run' }, providerTierModels: { x: { balanced: 'm-tier' } } }
    ])
    expect(r.stepRuns[0]?.modelSource).toEqual({ provider: 'step', model: 'step' })
  })

  describe('approval gates', () => {
    it('lets the user edit the output at an "after" gate', async () => {
      const provider = scripted(() => 'draft')
      const decisions: ApprovalDecision[] = [{ action: 'approve', editedOutput: 'edited' }]
      const { h, events } = host(provider, { requestApproval: async () => decisions.shift() as ApprovalDecision })
      const r = run(factory([step({ id: 'a', prompt: 'a', gate: 'after' }), step({ id: 'b', prompt: 'saw {{previous}}' })]))
      await executeRun({ run: r, host: h, signal: new AbortController().signal })
      expect(r.stepRuns[0]?.output).toBe('edited')
      expect(r.stepRuns[1]?.prompt).toBe('saw edited')
      expect(events.some((e) => e.type === 'approval.resolved' && e.edited)).toBe(true)
    })

    it('stops before calling the model when a "before" gate is rejected', async () => {
      const provider = scripted(() => 'x')
      const { h } = host(provider, { requestApproval: async () => ({ action: 'reject', reason: 'no' }) })
      const r = run(factory([step({ id: 'a', prompt: 'a', gate: 'before' })]))
      await executeRun({ run: r, host: h, signal: new AbortController().signal })
      expect(r.status).toBe('cancelled')
      expect(r.error).toContain('no')
      expect(provider.requests).toHaveLength(0)
      expect(r.stepRuns[0]?.status).toBe('cancelled')
    })

    it('marks the run awaiting-approval while waiting', async () => {
      const provider = scripted(() => 'x')
      let statusWhileWaiting = ''
      const r = run(factory([step({ id: 'a', prompt: 'a', gate: 'after' })]))
      const { h } = host(provider, { requestApproval: async () => ((statusWhileWaiting = r.status), { action: 'approve' }) })
      await executeRun({ run: r, host: h, signal: new AbortController().signal })
      expect(statusWhileWaiting).toBe('awaiting-approval')
      expect(r.status).toBe('succeeded')
    })
  })

  describe('loops', () => {
    const loop = (stopWhen?: string, max = 3) =>
      step({
        id: 'loop', prompt: '', kind: 'loop', maxIterations: max, stopWhen,
        steps: [step({ id: 'review', prompt: 'review {{previous}} #{{iteration}}' }), step({ id: 'fix', prompt: 'fix {{steps.review.output}}' })]
      })

    it('stops when the stop text appears', async () => {
      const provider = scripted((req) => (req.prompt.startsWith('review') && req.prompt.endsWith('#2') ? 'All good. DONE' : 'meh'))
      const r = run(factory([loop('done')]))
      await executeRun({ run: r, host: host(provider).h, signal: new AbortController().signal })
      expect(r.status).toBe('succeeded')
      expect(r.stepRuns.filter((s) => s.stepId === 'review').map((s) => s.path)).toEqual(['loop#1/review', 'loop#2/review'])
      expect(r.stepRuns.find((s) => s.path === 'loop')?.status).toBe('succeeded')
    })

    it('is capped by maxIterations', async () => {
      const provider = scripted(() => 'never')
      const r = run(factory([loop('NEVER-MATCHES', 2)]))
      await executeRun({ run: r, host: host(provider).h, signal: new AbortController().signal })
      expect(provider.requests).toHaveLength(4)
    })

    it('records that the stop text ended the loop, and in which pass', async () => {
      const provider = scripted((req) => (req.prompt.startsWith('review') && req.prompt.endsWith('#2') ? 'All good. DONE' : 'meh'))
      const r = run(factory([loop('done')]))
      await executeRun({ run: r, host: host(provider).h, signal: new AbortController().signal })
      expect(r.stepRuns.find((s) => s.path === 'loop')?.loopEnd).toEqual({ reason: 'stop-text', iterations: 2, stopText: 'done' })
    })

    it('records that the limit ended a loop whose stop text never appeared', async () => {
      const provider = scripted(() => 'never')
      const r = run(factory([loop('NEVER-MATCHES', 2)]))
      await executeRun({ run: r, host: host(provider).h, signal: new AbortController().signal })
      expect(r.status).toBe('succeeded')
      expect(r.stepRuns.find((s) => s.path === 'loop')?.loopEnd).toEqual({ reason: 'limit', iterations: 2, stopText: 'NEVER-MATCHES' })
    })

    it('records a plain completion for a loop with no stop text', async () => {
      const provider = scripted(() => 'x')
      const r = run(factory([loop(undefined, 2)]))
      await executeRun({ run: r, host: host(provider).h, signal: new AbortController().signal })
      expect(r.stepRuns.find((s) => s.path === 'loop')?.loopEnd).toEqual({ reason: 'completed', iterations: 2 })
    })

    it('feeds the previous iteration forward', async () => {
      const provider = scripted((req) => req.prompt)
      const r = run(factory([loop(undefined, 2)]), 'T')
      await executeRun({ run: r, host: host(provider).h, signal: new AbortController().signal })
      const second = r.stepRuns.find((s) => s.path === 'loop#2/review')
      expect(second?.prompt).toContain('review fix review')
    })
  })

  it('cancels mid-stream and keeps the partial output', async () => {
    const controller = new AbortController()
    const provider: ModelProvider = {
      id: 'slow', name: 'Slow',
      async *generate(req) {
        yield { type: 'text', text: 'partial' }
        if (req.signal.aborted) throw new AppError('Cancelled', 'cancelled')
        await new Promise((_, reject) => req.signal.addEventListener('abort', () => reject(new AppError('Cancelled', 'cancelled'))))
      }
    }
    const r = run(factory([step({ id: 'a', prompt: 'a' }), step({ id: 'b', prompt: 'b' })]))
    const { h } = host(provider, { emit: (e) => { if (e.type === 'step.delta') controller.abort() } })
    await executeRun({ run: r, host: h, signal: controller.signal })
    expect(r.status).toBe('cancelled')
    expect(r.stepRuns[0]?.status).toBe('cancelled')
    expect(r.stepRuns[0]?.output).toBe('partial')
  })

  it('remembers outputs of steps flagged remember', async () => {
    const provider = scripted(() => 'learned')
    const saved: string[] = []
    const { h, events } = host(provider, { remember: async (_f, _s, text) => (saved.push(text), 'mem_9') })
    const r = run(factory([step({ id: 'a', prompt: 'a', remember: true })]))
    await executeRun({ run: r, host: h, signal: new AbortController().signal })
    expect(saved).toEqual(['learned'])
    expect(events.some((e) => e.type === 'memory.saved')).toBe(true)
  })

  it('emits a coherent event stream', async () => {
    const provider = scripted(() => 'hello')
    const { h, events } = host(provider)
    await executeRun({ run: run(factory([step({ id: 'a', prompt: 'a' })])), host: h, signal: new AbortController().signal })
    const types = events.map((e) => e.type)
    expect(types[0]).toBe('step.started')
    expect(types.at(-1)).toBe('step.finished')
    const text = events.filter((e): e is Extract<EngineEvent, { type: 'step.delta' }> => e.type === 'step.delta').map((e) => e.text).join('')
    expect(text).toBe('hello')
  })
})

export type { RunEvent }

describe('letting a CLI provider edit the project (ADR-0031)', () => {
  const withProject = { context: { projectPath: '/proj', include: [], exclude: [], maxBytes: 60_000, includeTree: true } }
  const editor = (provider: ModelProvider) => (sel: { providerId?: string; model?: string }) =>
    Promise.resolve({ provider, providerId: sel.providerId ?? 'fake', providerName: 'Fake', model: sel.model, canEditProject: true })

  async function go(extra: Parameters<typeof createRun>[2], f = factory([step({ id: 'a', prompt: 'a' })], withProject), canEdit = true) {
    const provider = scripted(() => 'x')
    const { h } = host(provider, canEdit ? { resolveProvider: editor(provider) } : {})
    const r = createRun(f, 'task', extra)
    await executeRun({ run: r, host: h, signal: new AbortController().signal })
    return { r, request: provider.requests[0] }
  }

  it('allows edits on a run a person started in a factory with a project folder, and records it', async () => {
    for (const trigger of [undefined, 'manual', 'rerun', 'resume'] as const) {
      const { r, request } = await go({ trigger })
      expect(request?.allowEdits, String(trigger)).toBe(true)
      expect(request?.cwd).toBe('/proj')
      expect(r.stepRuns[0]?.cliEdits).toBe(true)
    }
  })

  it('never lets a review step edit, even on a run that allows edits (ADR-0115)', async () => {
    const f = factory([step({ id: 'w', kind: 'generate', prompt: 'w' }), step({ id: 'r', kind: 'review', prompt: 'r' })], withProject)
    const provider = scripted(() => 'x')
    const { h } = host(provider, { resolveProvider: editor(provider) })
    const r = createRun(f, 'task', { trigger: 'manual' })
    await executeRun({ run: r, host: h, signal: new AbortController().signal })
    expect(provider.requests[0]?.allowEdits).toBe(true)
    expect(provider.requests[1]?.allowEdits).toBe(false)
    expect(provider.requests[1]?.proposeFiles).toBe(false)
    expect(provider.requests[0]?.proposeFiles).toBeUndefined()
    expect(provider.requests[1]?.cwd).toBe('/proj')
    expect(r.stepRuns[0]?.cliEdits).toBe(true)
    expect(r.stepRuns[1]?.cliEdits).toBeUndefined()
  })

  it('gives the task coverage review a larger diff budget than the other steps', async () => {
    const budgets: Array<number | undefined> = []
    const provider = scripted(() => 'x')
    const f = factory([
      step({ id: 'a', kind: 'review', prompt: '{{diff}}', verifies: 'acceptance' }),
      step({ id: 'b', kind: 'review', prompt: '{{diff}}', verifies: 'security' })
    ])
    const { h } = host(provider, { buildDiff: async (_f: unknown, budget?: number) => (budgets.push(budget), 'd') })
    const r = createRun(f, 'task')
    r.verification = { categories: ['acceptance', 'security'], sources: {} }
    await executeRun({ run: r, host: h, signal: new AbortController().signal })
    expect(budgets).toEqual([120 * 1024, undefined])
  })

  it('never allows edits on scheduled or CI-started runs', async () => {
    for (const trigger of ['schedule', 'ci'] as const) {
      const { r, request } = await go({ trigger })
      expect(request?.allowEdits, trigger).toBe(false)
      expect(r.stepRuns[0]?.cliEdits).toBeUndefined()
    }
  })

  it('does not allow edits without a project folder', async () => {
    const { r, request } = await go({ trigger: 'manual' }, factory([step({ id: 'a', prompt: 'a' })]))
    expect(request?.allowEdits).toBe(false)
    expect(r.stepRuns[0]?.cliEdits).toBeUndefined()
  })

  it('records no edits for a provider that cannot edit', async () => {
    const { r } = await go({ trigger: 'manual' }, undefined, false)
    expect(r.stepRuns[0]?.cliEdits).toBeUndefined()
  })
})

const verdictBlock = (category: string, verdict: 'pass' | 'fail') => `\`\`\`verification\n${JSON.stringify({ category, verdict, findings: verdict === 'fail' ? ['fix it'] : [] })}\n\`\`\``
const loopOf = (body: Step[], extra: Partial<Step> = {}): Step => ({ ...step({ id: 'verify', prompt: '' }), kind: 'loop', maxIterations: 3, steps: body, ...extra })

describe('{{files}} in a loop (ADR-0120)', () => {
  it('reads the project again at the start of every pass, so a step sees what the one before it wrote', async () => {
    let reads = 0
    const seen: string[] = []
    const provider = scripted((req) => (seen.push(req.prompt), 'x'))
    const f = factory([loopOf([step({ id: 'fixes', prompt: 'files: {{files}}' })], { maxIterations: 3 })])
    const { h } = host(provider, { buildFiles: async () => `v${++reads}` })
    const r = run(f)
    await executeRun({ run: r, host: h, signal: new AbortController().signal })
    expect(r.status).toBe('succeeded')
    expect(seen).toEqual(['files: v1', 'files: v2', 'files: v3'])
  })

  it('reads them once per pass and not at all when no prompt asks for them', async () => {
    let reads = 0
    const provider = scripted(() => 'x')
    const asks = factory([loopOf([step({ id: 'a', prompt: '{{files}}' }), step({ id: 'b', prompt: '{{files}} again' })], { maxIterations: 2 })])
    await executeRun({ run: run(asks), host: host(provider, { buildFiles: async () => (reads++, 'F') }).h, signal: new AbortController().signal })
    expect(reads).toBe(2)
    reads = 0
    const never = factory([loopOf([step({ id: 'a', prompt: 'no variables' })], { maxIterations: 2 })])
    await executeRun({ run: run(never), host: host(provider, { buildFiles: async () => (reads++, 'F') }).h, signal: new AbortController().signal })
    expect(reads).toBe(0)
  })

  it('gives the autopilot template\'s fixes step the current diff next to the files', async () => {
    const { TEMPLATES } = await import('../src/core/templates')
    const verify = TEMPLATES.find((t) => t.id === 'autopilot')?.steps.find((s) => s.id === 'verify')
    const fixes = verify?.steps?.find((s) => s.id === 'fixes')
    expect(fixes?.prompt).toContain('{{files}}')
    expect(fixes?.prompt).toContain('{{diff}}')
  })
})

describe('a check that cannot run in a verified loop (ADR-0120)', () => {
  const ui = (): Step => ({ ...step({ id: 'ui-run', prompt: '', kind: 'device' } as never), kind: 'device', verifies: 'ui', gate: 'none', app: AppRunConfigSchema.parse({ web: { command: 'npm run dev', url: 'http://localhost:5173' } }) } as Step)
  const base = (): Step => ({ ...step({ id: 'base', prompt: 'review base' }), verifies: 'baseline' })
  const handle = (): WebHandle => ({ url: 'http://localhost:5173/', reused: false, startMs: 1, readyMs: 1, keep: 'run', release: async () => undefined })
  const project = async () => ({ context: { projectPath: await tempDir('aif-verdict-'), include: [], exclude: [], maxBytes: 60_000, includeTree: true }, trustCommands: true })

  function setup(start: (n: number) => Promise<WebHandle>, extra: Partial<Parameters<typeof host>[1]> = {}) {
    let starts = 0
    return host(scripted(() => verdictBlock('baseline', 'pass')), {
      web: { start: async () => start(++starts), capture: async () => undefined },
      ...extra
    })
  }
  const verified = (body: Step[], extra: Partial<Step> = {}): Step => loopOf(body, { stopWhenVerified: true, ...extra })
  const input = 'Fix the layout of the settings page'

  it('fails that round with the reason, and the next round gets its chance', async () => {
    const { h, events } = setup(async (n) => {
      if (n === 1) throw new WebStartError('Nothing answered at http://localhost:5173/ within 90 seconds.', 'wait-ready', 'timeout')
      return handle()
    })
    const r = run(factory([verified([base(), ui()])], await project()), input)
    await executeRun({ run: r, host: h, signal: new AbortController().signal })
    expect(r.status).toBe('succeeded')
    expect(r.stepRuns.find((s) => s.path === 'verify#1/ui-run')).toMatchObject({ status: 'failed', error: expect.stringContaining('Nothing answered') })
    expect(r.stepRuns.find((s) => s.path === 'verify#2/ui-run')?.status).toBe('succeeded')
    expect(r.stepRuns.find((s) => s.path === 'verify')?.loopEnd).toMatchObject({ reason: 'verified', iterations: 2 })
    const rounds = events.filter((e) => e.type === 'verification.round') as Extract<EngineEvent, { type: 'verification.round' }>[]
    expect(rounds[0]?.results.find((x) => x.category === 'ui')).toMatchObject({ verdict: 'fail', findings: [expect.stringContaining('did not finish: Web: Nothing answered')] })
  })

  it('ends the loop in the usual way when every round fails, and the steps after the failed one still ran', async () => {
    const { h } = setup(async () => Promise.reject(new WebStartError('Port in use: something answers there.', 'start-server')))
    const r = run(factory([verified([ui(), base()], { maxIterations: 2 })], await project()), input)
    await executeRun({ run: r, host: h, signal: new AbortController().signal })
    expect(r.status).toBe('failed')
    expect(r.error).toMatch(/User interface.*still failing after 2 rounds|still failing after 2 rounds/)
    expect(r.stepRuns.find((s) => s.path === 'verify#1/base')?.status).toBe('succeeded')
    expect(r.stepRuns.find((s) => s.path === 'verify#2/ui-run')?.status).toBe('failed')
  })

  it('still ends the run when the failing step verifies nothing, or the loop is not a verified one', async () => {
    const fail = async () => Promise.reject(new WebStartError('boom', 'start-server'))
    const plain = { ...ui(), verifies: undefined } as Step
    const a = run(factory([verified([base(), plain])], await project()), 'Rename a variable')
    await executeRun({ run: a, host: setup(fail).h, signal: new AbortController().signal })
    expect(a.status).toBe('failed')
    expect(a.error).toContain('boom')
    const b = run(factory([loopOf([ui()])], await project()), input)
    await executeRun({ run: b, host: setup(fail).h, signal: new AbortController().signal })
    expect(b.status).toBe('failed')
    expect(b.error).toContain('boom')
  })

  it('never turns a cancel into a verdict', async () => {
    const controller = new AbortController()
    const { h } = setup(async () => (controller.abort(), Promise.reject(new Error('aborted'))))
    const r = run(factory([verified([base(), ui()])], await project()), input)
    await executeRun({ run: r, host: h, signal: controller.signal })
    expect(r.status).toBe('cancelled')
  })

  it('does not hide a rejected gate or a stopped budget behind a verdict', async () => {
    const { h } = setup(async () => handle(), { requestApproval: async () => ({ action: 'reject' }) })
    const gated = { ...ui(), gate: 'before' } as Step
    const r = run(factory([verified([base(), gated], { maxIterations: 2 })], { ...(await project()), trustCommands: false }), input)
    await executeRun({ run: r, host: h, signal: new AbortController().signal })
    expect(r.status).toBe('cancelled')
    expect(r.stepRuns.filter((s) => s.path.endsWith('/ui-run'))).toHaveLength(1)
  })
})
