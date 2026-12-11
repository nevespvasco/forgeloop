import { describe, expect, it } from 'vitest'
import type { CommandAccess } from '../src/shared/domain'
import { createRun, executeRun, type EngineEvent, type EngineHost, type ResolvedProvider } from '../src/core/engine/engine'
import { resolveRunAccess } from '../src/core/engine/run-access'
import { AppError } from '../src/core/errors'
import type { Chunk, GenerateRequest, ModelProvider, PermissionAnswer } from '../src/core/providers/types'
import { factory, host, step, type ApprovalDecision } from './engine-helpers'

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
      const r = createRun(factory([step({ id: 'a', prompt: 'a' })], { ...project, unattendedCommandAccess: true }), 'task', { trigger })
      await executeRun({ run: r, host: h, signal: new AbortController().signal })
      expect(provider.requests[0]?.allowEdits, trigger).toBe(true)
      expect(provider.requests[0]?.commandAccess).toEqual(access('all'))
      expect(typeof provider.requests[0]?.onPermission).toBe('function')
      expect(r.stepRuns[0]?.cliCommands).toBe('all')
    }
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
