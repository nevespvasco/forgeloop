import { describe, expect, it } from 'vitest'
import type { CommandAccess } from '../src/shared/domain'
import { createRun, executeRun, type EngineEvent, type EngineHost, type ResolvedProvider } from '../src/core/engine/engine'
import { resolveRunAccess } from '../src/core/engine/run-access'
import { AppError } from '../src/core/errors'
import type { Chunk, GenerateRequest, ModelProvider, PermissionAnswer } from '../src/core/providers/types'
import { factory, host, step, type ApprovalDecision } from './engine-helpers'
import { EDIT_IN_PLACE_RULE, FILE_PROPOSAL_RULE } from '../src/shared/artifacts'
import { autonomousPolicy, guardedPolicy } from '../src/shared/autonomy-helpers'
import { MAX_ASK_TEXT } from '../src/core/policy/ask-text'

const access = (level: CommandAccess['level'], ask: string[] = ['git push']): CommandAccess => ({ level, allowed: [], ask })

describe('what a model step may do in the project (ADR-0034)', () => {
  const base = { providerAccess: undefined, supported: true, hasProject: true } as const
  const resolve = (over: Partial<Parameters<typeof resolveRunAccess>[0]> & { factory?: object } = {}) =>
    resolveRunAccess({ factory: {}, trigger: 'manual', ...base, ...over } as Parameters<typeof resolveRunAccess>[0])

  it('lets an attended run edit, and run commands at the provider’s default level', () => {
    expect(resolve({ providerAccess: access('all') })).toEqual({ allowEdits: true, commandAccess: access('all') })
    expect(resolve({ providerAccess: access('allowed') }).commandAccess?.level).toBe('allowed')
    for (const trigger of [undefined, 'rerun', 'resume'] as const) expect(resolve({ trigger, providerAccess: access('all') }).allowEdits).toBe(true)
  })

  it('edits only, with no commands, when nobody chose a level', () => {
    expect(resolve()).toEqual({ allowEdits: true })
    expect(resolve({ providerAccess: access('edits') })).toEqual({ allowEdits: true })
  })

  it('lets the factory’s own setting win over the provider’s default, in both directions', () => {
    expect(resolve({ providerAccess: access('all'), factory: { commandAccess: access('edits') } })).toEqual({ allowEdits: true })
    expect(resolve({ providerAccess: access('edits'), factory: { commandAccess: access('allowed') } }).commandAccess?.level).toBe('allowed')
  })

  it('gives nothing to a provider that cannot do command access, whatever the factory says', () => {
    expect(resolve({ supported: false, factory: { commandAccess: access('all') } })).toEqual({ allowEdits: true })
    expect(resolve({ supported: false, trigger: 'ci', factory: { commandAccess: access('all'), unattendedCommandAccess: true } })).toEqual({ allowEdits: false })
  })

  it('keeps schedule and CI runs to proposals unless the factory opted in', () => {
    for (const trigger of ['schedule', 'ci', 'autopilot'] as const) {
      expect(resolve({ trigger, providerAccess: access('all') }), trigger).toEqual({ allowEdits: false })
      expect(resolve({ trigger, factory: { commandAccess: access('all'), unattendedCommandAccess: false } })).toEqual({ allowEdits: false })
    }
  })

  it('gives an opted-in factory’s unattended runs what attended runs get', () => {
    for (const trigger of ['schedule', 'ci', 'autopilot'] as const) {
      expect(resolve({ trigger, providerAccess: access('all'), factory: { unattendedCommandAccess: true } }), trigger).toEqual({
        allowEdits: true,
        commandAccess: access('all')
      })
    }
  })

  it('does nothing for the opt-in at the edits level: it never lets unattended runs edit on their own', () => {
    expect(resolve({ trigger: 'ci', factory: { commandAccess: access('edits'), unattendedCommandAccess: true } })).toEqual({ allowEdits: false })
    expect(resolve({ trigger: 'schedule', factory: { unattendedCommandAccess: true } })).toEqual({ allowEdits: false })
  })

  it('needs a project folder', () => {
    expect(resolve({ hasProject: false, providerAccess: access('all') })).toEqual({ allowEdits: false })
    expect(resolve({ hasProject: false, trigger: 'ci', factory: { commandAccess: access('all'), unattendedCommandAccess: true } })).toEqual({ allowEdits: false })
  })
})

describe('a CLI provider asking to run a command during a step', () => {
  const project = { context: { projectPath: '/proj', include: [], exclude: [], maxBytes: 60_000, includeTree: true } }

  /** A provider that asks about each command through `onPermission`, like the Claude CLI does, then answers. */
  function asking(commands: string[]) {
    const requests: GenerateRequest[] = []
    const answers: PermissionAnswer[] = []
    const provider: ModelProvider & { requests: GenerateRequest[]; answers: PermissionAnswer[] } = {
      id: 'fake',
      name: 'Fake',
      requests,
      answers,
      async *generate(request): AsyncGenerator<Chunk> {
        requests.push(request)
        for (const text of commands) answers.push(await (request.onPermission as NonNullable<GenerateRequest['onPermission']>)({ tool: 'Bash', text }))
        yield { type: 'text', text: 'done' }
        yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }
      }
    }
    return provider
  }

  const resolver =
    (provider: ModelProvider, extra: Partial<ResolvedProvider> = {}): EngineHost['resolveProvider'] =>
    async (sel) => ({ provider, providerId: 'fake', providerName: 'Fake', model: sel.model, canEditProject: true, supportsCommandAccess: true, commandAccess: access('all'), ...extra })

  it('pauses the step on a command gate that carries the command, then tells the tool the answer', async () => {
    const provider = asking(['pnpm test'])
    const seen: { gate: string; runStatus: string; stepStatus: string; pending?: unknown }[] = []
    const r = createRun(factory([step({ id: 'a', prompt: 'a' })], project), 'task', { trigger: 'manual' })
    const { h, events } = host(provider, {
      resolveProvider: resolver(provider),
      requestApproval: async (path, gate) => {
        const stepRun = r.stepRuns.find((s) => s.path === path)
        seen.push({ gate, runStatus: r.status, stepStatus: stepRun?.status ?? '?', pending: stepRun?.pendingCommand })
        return { action: 'approve' }
      }
    })
    const finished = await executeRun({ run: r, host: h, signal: new AbortController().signal })

    expect(seen).toEqual([{ gate: 'command', runStatus: 'awaiting-approval', stepStatus: 'awaiting-approval', pending: { tool: 'Bash', text: 'pnpm test' } }])
    expect(provider.answers).toEqual([{ allow: true }])
    expect(finished.status).toBe('succeeded')
    const stepRun = finished.stepRuns[0]
    expect(stepRun?.output).toBe('done')
    expect(stepRun?.pendingCommand).toBeUndefined()
    expect(stepRun?.cliCommands).toBe('all')
    expect(stepRun?.cliEdits).toBe(true)

    const asked = events.find((e): e is Extract<EngineEvent, { type: 'approval.requested' }> => e.type === 'approval.requested')
    expect(asked).toMatchObject({ gate: 'command', step: { pendingCommand: { tool: 'Bash', text: 'pnpm test' } } })
    expect(events.find((e) => e.type === 'approval.resolved')).toMatchObject({ action: 'approve', command: { tool: 'Bash', text: 'pnpm test' } })
  })

  it('tells the tool a refusal, with the reason, and the step carries on instead of stopping the run', async () => {
    const provider = asking(['git push origin main', 'pnpm test'])
    const decisions: ApprovalDecision[] = [{ action: 'reject', reason: 'not on main' }, { action: 'approve' }]
    const { h, events } = host(provider, { resolveProvider: resolver(provider), requestApproval: async () => decisions.shift() as ApprovalDecision })
    const r = createRun(factory([step({ id: 'a', prompt: 'a' })], project), 'task', { trigger: 'manual' })
    const finished = await executeRun({ run: r, host: h, signal: new AbortController().signal })

    expect(provider.answers).toEqual([{ allow: false, reason: 'not on main' }, { allow: true }])
    expect(finished.status).toBe('succeeded')
    expect(finished.stepRuns.map((s) => [s.status, s.output])).toEqual([['succeeded', 'done']])
    const resolved = events.filter((e): e is Extract<EngineEvent, { type: 'approval.resolved' }> => e.type === 'approval.resolved')
    expect(resolved).toMatchObject([
      { action: 'reject', reason: 'not on main', command: { text: 'git push origin main' } },
      { action: 'approve', command: { text: 'pnpm test' } }
    ])
  })

  describe('a long request (never cut: shown whole or refused)', () => {
    const END = '\ngit push origin main'
    const long = (size: number, start = 'echo ') => start.padEnd(size - END.length, 'x') + END

    /** Runs one step that asks for each call in turn, and approves whatever reaches a person. */
    async function answersTo(
      calls: { tool: string; text: string; outsideProject?: boolean; toolKind?: 'fetch' }[],
      options: { trigger?: 'manual' | 'autopilot'; autonomy?: ReturnType<typeof autonomousPolicy>; always?: boolean } = {}
    ) {
      const answers: PermissionAnswer[] = []
      const provider: ModelProvider = {
        id: 'fake',
        name: 'Fake',
        async *generate(request): AsyncGenerator<Chunk> {
          for (const call of calls) answers.push(await (request.onPermission as NonNullable<GenerateRequest['onPermission']>)(call))
          yield { type: 'text', text: 'done' }
          yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }
        }
      }
      const { h, events } = host(provider, { resolveProvider: resolver(provider), requestApproval: async () => ({ action: 'approve', ...(options.always ? { always: true } : {}) }) })
      const r = createRun(factory([step({ id: 'a', kind: 'generate', prompt: 'a' })], { ...project, unattendedCommandAccess: true }), 'task', { trigger: options.trigger ?? 'manual', autonomy: options.autonomy })
      const finished = await executeRun({ run: r, host: h, signal: new AbortController().signal })
      const shown = events.flatMap((e) => (e.type === 'approval.requested' ? [e.step.pendingCommand?.text] : []))
      const rules = events.flatMap((e) => (e.type === 'policy.decision' ? [e.ruleId] : []))
      return { answers, shown, rules, status: finished.status }
    }

    it('shows a command just under and at the limit whole, to its last character', async () => {
      const texts = [long(MAX_ASK_TEXT - 1), long(MAX_ASK_TEXT)]
      const { answers, shown } = await answersTo(texts.map((text) => ({ tool: 'Bash', text })))
      expect(shown).toEqual(texts)
      expect(answers).toEqual([{ allow: true }, { allow: true }])
    })

    it('refuses one just over and far over the limit without asking, tells the model why, and the step goes on', async () => {
      for (const autonomy of [undefined, autonomousPolicy()])
        for (const trigger of ['manual', 'autopilot'] as const) {
          const { answers, shown, rules, status } = await answersTo([MAX_ASK_TEXT + 1, 1_500_000].map((size) => ({ tool: 'Bash', text: long(size) })), { trigger, autonomy })
          expect(shown).toEqual([])
          expect(answers).toMatchObject([{ allow: false, reason: expect.stringContaining('20001 characters') }, { allow: false, reason: expect.stringContaining('Split it') }])
          expect(rules).toEqual(['ask.too-long', 'ask.too-long'])
          expect(status).toBe('succeeded')
        }
    })

    it('finds an ask-first command after the first 2000 characters, whatever the level allows', async () => {
      const autonomy = autonomousPolicy()
      autonomy.permissions.askFirst = ['git push']
      const { shown } = await answersTo([{ tool: 'Bash', text: 'echo hi' }, { tool: 'Bash', text: long(5000) }], { autonomy })
      expect(shown).toEqual([long(5000)])
    })

    it('does not let "always allow" for one long command cover another that starts the same', async () => {
      const autonomy = guardedPolicy()
      autonomy.permissions.askFirst = []
      autonomy.permissions.allowAlways = 'run'
      autonomy.permissions.unmatched = 'ask'
      const start = 'node '.padEnd(3000, 'x')
      const { shown } = await answersTo([`${start}1`, `${start}1`, `${start}2`].map((text) => ({ tool: 'Bash', text, toolKind: 'fetch' as const })), { autonomy: { ...autonomy, permissions: { ...autonomy.permissions, network: 'ask' } }, always: true })
      expect(shown).toEqual([`${start}1`, `${start}2`])
    })

    it('still lets the policy settle a large file edit by its kind, but never puts one it cannot show before a person', async () => {
      const text = JSON.stringify({ content: 'x'.repeat(MAX_ASK_TEXT) })
      const { answers, shown, rules } = await answersTo([{ tool: 'Write', text }, { tool: 'Write', text, outsideProject: true }], { autonomy: autonomousPolicy() })
      expect(answers).toMatchObject([{ allow: true }, { allow: false }])
      expect(shown).toEqual([])
      expect(rules).toEqual(['files.edits', 'ask.too-long'])
    })

    it('marks the characters that can hide or reorder a command, and keeps its lines', async () => {
      const { shown } = await answersTo([{ tool: 'Bash', text: 'ls\r\n\techo \u202egnp\u200b\u0007\rx\u061c\u00ad' }])
      expect(shown).toEqual(['ls\n\techo \ufffdgnp\ufffd\ufffd\ufffdx\ufffd\ufffd'])
    })
  })

  it('does not offer commands on an unattended run, until the factory opts in', async () => {
    for (const trigger of ['schedule', 'ci', 'autopilot'] as const) {
      const provider = asking([])
      const { h } = host(provider, { resolveProvider: resolver(provider) })
      const r = createRun(factory([step({ id: 'a', prompt: 'a' })], project), 'task', { trigger })
      await executeRun({ run: r, host: h, signal: new AbortController().signal })
      expect(provider.requests[0]?.allowEdits, trigger).toBe(false)
      expect(provider.requests[0]?.commandAccess).toBeUndefined()
      expect(provider.requests[0]?.onPermission).toBeUndefined()
      expect(r.stepRuns[0]?.cliCommands).toBeUndefined()
    }
    for (const trigger of ['schedule', 'ci', 'autopilot'] as const) {
      const provider = asking([])
      const { h } = host(provider, { resolveProvider: resolver(provider) })
      const r = createRun(factory([step({ id: 'a', kind: 'generate', prompt: 'a' })], { ...project, unattendedCommandAccess: true }), 'task', { trigger })
      await executeRun({ run: r, host: h, signal: new AbortController().signal })
      expect(provider.requests[0]?.allowEdits, trigger).toBe(true)
      expect(provider.requests[0]?.commandAccess).toEqual(access('all'))
      expect(typeof provider.requests[0]?.onPermission).toBe('function')
      expect(r.stepRuns[0]?.cliCommands).toBe('all')
      expect(r.stepRuns[0]?.cliEdits).toBe(true)
    }
  })

  it('keeps every step but the ones that write the change read-only on an unattended run (ADR-0140)', async () => {
    for (const kind of ['plan', 'custom', 'review', 'test', 'document'] as const) {
      const provider = asking([])
      const { h } = host(provider, { resolveProvider: resolver(provider) })
      const r = createRun(factory([step({ id: 'a', kind, prompt: 'a' })], { ...project, unattendedCommandAccess: true }), 'task', { trigger: 'autopilot' })
      await executeRun({ run: r, host: h, signal: new AbortController().signal })
      expect(provider.requests[0]?.allowEdits, kind).toBe(false)
      expect(provider.requests[0]?.commandAccess, kind).toBeUndefined()
      expect(r.stepRuns[0]?.cliEdits, kind).toBeUndefined()
    }
    for (const kind of ['generate', 'refine'] as const) {
      const provider = asking([])
      const { h } = host(provider, { resolveProvider: resolver(provider) })
      const r = createRun(factory([step({ id: 'a', kind, prompt: 'a' })], { ...project, unattendedCommandAccess: true }), 'task', { trigger: 'autopilot' })
      await executeRun({ run: r, host: h, signal: new AbortController().signal })
      expect(r.stepRuns[0]?.cliEdits, kind).toBe(true)
      expect(provider.requests[0]?.unattended, kind).toBe(true)
    }
    // A person watching keeps what it had: every step but a review may edit.
    const provider = asking([])
    const { h } = host(provider, { resolveProvider: resolver(provider) })
    const r = createRun(factory([step({ id: 'a', kind: 'plan', prompt: 'a' })], project), 'task', { trigger: 'manual' })
    await executeRun({ run: r, host: h, signal: new AbortController().signal })
    expect(provider.requests[0]?.allowEdits).toBe(true)
    expect(provider.requests[0]?.unattended).toBeUndefined()
  })

  it('never lets a rule allow a file outside the project: refused with nobody there, asked when someone is (ADR-0140)', async () => {
    const outside = (trigger: 'autopilot' | 'manual') => {
      const answers: PermissionAnswer[] = []
      const provider: ModelProvider & { answers: PermissionAnswer[] } = {
        id: 'fake',
        name: 'Fake',
        answers,
        async *generate(request): AsyncGenerator<Chunk> {
          answers.push(await (request.onPermission as NonNullable<GenerateRequest['onPermission']>)({ tool: 'Write', text: '/home/u/.bashrc', outsideProject: true }))
          yield { type: 'text', text: 'done' }
          yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }
        }
      }
      return provider
    }
    const gates: string[] = []
    const unattended = outside('autopilot')
    const one = host(unattended, { resolveProvider: resolver(unattended), requestApproval: async (_p, gate) => (gates.push(gate), { action: 'approve' }) })
    const r1 = createRun(factory([step({ id: 'a', kind: 'generate', prompt: 'a' })], { ...project, unattendedCommandAccess: true }), 'task', { trigger: 'autopilot', autonomy: autonomousPolicy() })
    await executeRun({ run: r1, host: one.h, signal: new AbortController().signal })
    expect(unattended.answers).toMatchObject([{ allow: false }])
    expect(gates).toEqual([])
    expect(one.events.find((e) => e.type === 'policy.decision')).toMatchObject({ verdict: 'deny', ruleId: 'files.outside-project' })

    const attended = outside('manual')
    const two = host(attended, { resolveProvider: resolver(attended), requestApproval: async (_p, gate) => (gates.push(gate), { action: 'reject' }) })
    const r2 = createRun(factory([step({ id: 'a', kind: 'generate', prompt: 'a' })], project), 'task', { trigger: 'manual', autonomy: autonomousPolicy() })
    await executeRun({ run: r2, host: two.h, signal: new AbortController().signal })
    expect(gates).toEqual(['command'])
    expect(attended.answers).toMatchObject([{ allow: false }])
  })

  it('asks an unattended step that edits in place for no whole files, and leaves attended prompts alone (ADR-0140)', async () => {
    const prompt = `Do the task.\n\n${FILE_PROPOSAL_RULE}`
    const run = async (trigger: 'autopilot' | 'manual') => {
      const provider = asking([])
      const { h } = host(provider, { resolveProvider: resolver(provider) })
      const r = createRun(factory([step({ id: 'a', kind: 'generate', prompt })], { ...project, unattendedCommandAccess: true }), 'task', { trigger })
      await executeRun({ run: r, host: h, signal: new AbortController().signal })
      return { sent: provider.requests[0]?.prompt ?? '', stored: r.stepRuns[0]?.prompt ?? '' }
    }
    const unattended = await run('autopilot')
    expect(unattended.sent).not.toContain(FILE_PROPOSAL_RULE)
    expect(unattended.sent).toContain(EDIT_IN_PLACE_RULE)
    expect(unattended.stored).toContain(EDIT_IN_PLACE_RULE)
    const attended = await run('manual')
    expect(attended.sent).toContain(FILE_PROPOSAL_RULE)
  })

  it('pastes only the tree and the instruction files into an unattended step that edits in place (ADR-0140)', async () => {
    const files = 'Project tree (p):\np/\n\n### File: AGENTS.md\n```md\nRULES\n```\n\n### File: src/big.ts\n```ts\nBIG SOURCE\n```\n'
    const run = async (trigger: 'autopilot' | 'manual', kind: 'generate' | 'plan') => {
      const provider = asking([])
      const { h } = host(provider, { resolveProvider: resolver(provider), buildFiles: async () => files })
      const r = createRun(factory([step({ id: 'a', kind, prompt: 'Project context:\n{{files}}\n\nDo it.' })], { ...project, unattendedCommandAccess: true }), 'task', { trigger })
      await executeRun({ run: r, host: h, signal: new AbortController().signal })
      return provider.requests[0]?.prompt ?? ''
    }
    const edits = await run('autopilot', 'generate')
    expect(edits).toContain('RULES')
    expect(edits).not.toContain('BIG SOURCE')
    expect(edits).toContain('Do it.')
    // A step that cannot open files itself, or one a person watches, still gets the whole project.
    expect(await run('autopilot', 'plan')).toContain('BIG SOURCE')
    expect(await run('manual', 'generate')).toContain('BIG SOURCE')
  })

  it('sends the factory’s own ask-first list, not the provider’s', async () => {
    const provider = asking([])
    const { h } = host(provider, { resolveProvider: resolver(provider) })
    const own = { level: 'allowed' as const, allowed: ['pnpm test'], ask: ['deploy'] }
    const r = createRun(factory([step({ id: 'a', prompt: 'a' })], { ...project, commandAccess: own }), 'task', { trigger: 'manual' })
    await executeRun({ run: r, host: h, signal: new AbortController().signal })
    expect(provider.requests[0]?.commandAccess).toEqual(own)
    expect(r.stepRuns[0]?.cliCommands).toBe('allowed')
  })

  it('passes nothing for a provider that cannot do command access', async () => {
    const provider = asking([])
    const { h } = host(provider, { resolveProvider: resolver(provider, { supportsCommandAccess: false }) })
    const r = createRun(factory([step({ id: 'a', prompt: 'a' })], project), 'task', { trigger: 'manual' })
    await executeRun({ run: r, host: h, signal: new AbortController().signal })
    expect(provider.requests[0]?.allowEdits).toBe(true)
    expect(provider.requests[0]?.commandAccess).toBeUndefined()
    expect(r.stepRuns[0]?.cliCommands).toBeUndefined()
  })

  it('ends the run as cancelled when it is stopped while a command waits for an answer', async () => {
    const provider = asking(['pnpm test'])
    const controller = new AbortController()
    const { h } = host(provider, {
      resolveProvider: resolver(provider),
      requestApproval: (_path, _gate, signal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(new AppError('Cancelled', 'cancelled')))
          queueMicrotask(() => controller.abort())
        })
    })
    const r = createRun(factory([step({ id: 'a', prompt: 'a' })], project), 'task', { trigger: 'manual' })
    const finished = await executeRun({ run: r, host: h, signal: controller.signal })
    expect(finished.status).toBe('cancelled')
    expect(finished.stepRuns[0]?.pendingCommand).toBeUndefined()
  })
})
