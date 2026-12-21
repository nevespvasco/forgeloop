import { describe, expect, it } from 'vitest'
import type { AutonomyPolicy, CommandAccess } from '../src/shared/domain'
import { autonomousPolicy, supervisedPolicy } from '../src/shared/autonomy-helpers'
import { createRun, executeRun, type EngineHost, type ResolvedProvider } from '../src/core/engine/engine'
import type { Chunk, GenerateRequest, ModelProvider, PermissionAnswer } from '../src/core/providers/types'
import { factory, host, scripted, step, type ApprovalDecision } from './engine-helpers'

const project = { context: { projectPath: '/proj', include: [], exclude: [], maxBytes: 60_000, includeTree: true } }
const afterGate = factory([step({ id: 'a', prompt: 'a', gate: 'after' })], project)

function policy(over: (p: AutonomyPolicy) => void = () => undefined): AutonomyPolicy {
  const p = autonomousPolicy()
  p.gates.checks = ['npm test']
  over(p)
  return p
}

async function runWith(
  autonomy: AutonomyPolicy | undefined,
  extra: Partial<EngineHost> = {},
  options: { trigger?: 'manual' | 'schedule' } = {}
) {
  const asked: string[] = []
  const { h, events } = host(scripted(() => 'hello'), {
    requestApproval: async (path, gate) => {
      asked.push(`${gate}:${path}`)
      return { action: 'approve' }
    },
    ...extra
  })
  const r = createRun(afterGate, 'task', { trigger: options.trigger ?? 'manual', autonomy })
  const finished = await executeRun({ run: r, host: h, signal: new AbortController().signal })
  return { finished, events, asked }
}

describe('autonomy policy at a step gate (ADR-0052)', () => {
  it('stores nothing on a supervised run and still waits for a person', async () => {
    const { finished, asked, events } = await runWith(supervisedPolicy())
    expect(finished.autonomy).toBeUndefined()
    expect(asked).toEqual(['after:a'])
    expect(events.some((e) => e.type === 'policy.decision')).toBe(false)
  })

  it('approves by itself once the checks pass, and records why', async () => {
    const calls: string[][] = []
    const { finished, asked, events } = await runWith(policy(), {
      autonomy: { paused: () => false, runChecks: async (commands) => (calls.push([...commands]), true) }
    })
    expect(finished.status).toBe('succeeded')
    expect(asked).toEqual([])
    expect(calls).toEqual([['npm test']])
    expect(events.find((e) => e.type === 'policy.decision')).toMatchObject({ verdict: 'allow', ruleId: 'gates.checks-passed' })
  })

  it('asks a person when a check fails', async () => {
    const { finished, asked } = await runWith(policy(), { autonomy: { paused: () => false, runChecks: async () => false } })
    expect(asked).toEqual(['after:a'])
    expect(finished.status).toBe('succeeded')
  })

  it('never approves with no checks to show for it', async () => {
    const { asked } = await runWith(policy((p) => (p.gates.checks = [])), { autonomy: { paused: () => false, runChecks: async () => true } })
    expect(asked).toEqual(['after:a'])
  })

  it('stops an unattended run whose checks fail instead of leaving it waiting', async () => {
    const { finished, asked, events } = await runWith(policy(), { autonomy: { paused: () => false, runChecks: async () => false } }, { trigger: 'schedule' })
    expect(asked).toEqual([])
    expect(finished.status).toBe('failed')
    expect(finished.error).toMatch(/autonomy policy \(unattended\.gates\.checks-not-passed\)/)
    expect(events.find((e) => e.type === 'policy.decision')).toMatchObject({ verdict: 'deny' })
  })

  it('lets the kill switch send everything back to a person', async () => {
    let paused = false
    const { asked } = await runWith(policy(), {
      autonomy: { paused: () => (paused = true), runChecks: async () => true }
    })
    expect(paused).toBe(true)
    expect(asked).toEqual(['after:a'])
  })

  it('skips gates when the policy says skip', async () => {
    const { asked, events } = await runWith(policy((p) => (p.gates = { ...p.gates, steps: 'skip' })))
    expect(asked).toEqual([])
    expect(events.find((e) => e.type === 'policy.decision')).toMatchObject({ ruleId: 'gates.skip' })
  })
})

describe('autonomy policy at a CLI tool question', () => {
  const access = (level: CommandAccess['level'], allowed: string[] = []): CommandAccess => ({ level, allowed, ask: ['git push'] })

  function asking(commands: string[]) {
    const answers: PermissionAnswer[] = []
    const provider: ModelProvider & { answers: PermissionAnswer[] } = {
      id: 'fake',
      name: 'Fake',
      answers,
      async *generate(request: GenerateRequest): AsyncGenerator<Chunk> {
        for (const text of commands) answers.push(await (request.onPermission as NonNullable<GenerateRequest['onPermission']>)({ tool: 'Bash', text }))
        yield { type: 'text', text: 'done' }
        yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }
      }
    }
    return provider
  }
  const resolver =
    (provider: ModelProvider, level: CommandAccess): EngineHost['resolveProvider'] =>
    async (sel) => ({ provider, providerId: 'fake', providerName: 'Fake', model: sel.model, canEditProject: true, supportsCommandAccess: true, commandAccess: level }) as ResolvedProvider

  async function ask(commands: string[], autonomy: AutonomyPolicy, decisions: ApprovalDecision[] = [], trigger: 'manual' | 'schedule' = 'manual', level = access('allowed', ['npm test'])) {
    const provider = asking(commands)
    const gates: string[] = []
    const { h, events } = host(provider, {
      resolveProvider: resolver(provider, level),
      requestApproval: async (_path, gate) => {
        gates.push(gate)
        return decisions.shift() ?? { action: 'approve' }
      }
    })
    const r = createRun(factory([step({ id: 'a', kind: 'generate', prompt: 'a' })], { ...project, unattendedCommandAccess: true }), 'task', { trigger, autonomy })
    const finished = await executeRun({ run: r, host: h, signal: new AbortController().signal })
    return { provider, gates, events, finished }
  }

  it('answers an unlisted command by the policy instead of a person when `unmatched` allows it', async () => {
    const { provider, gates, events } = await ask(['make build'], autonomousPolicy())
    expect(provider.answers).toEqual([{ allow: true }])
    expect(gates).toEqual([])
    expect(events.find((e) => e.type === 'policy.decision')).toMatchObject({ verdict: 'allow', ruleId: 'commands.unmatched' })
  })

  it('names the allowed commands in the refusal of an unlisted one, so the model picks one that runs (ADR-0151)', async () => {
    const policy = autonomousPolicy()
    policy.permissions.unmatched = 'deny'
    const { provider, events } = await ask(['npx playwright test'], policy, [], 'manual', access('allowed', ['npm test', 'npm run test:e2e']))
    expect(provider.answers).toEqual([{ allow: false, reason: 'Refused by the autonomy policy (commands.unmatched). Allowed commands: npm test; npm run test:e2e.' }])
    expect(events.find((e) => e.type === 'policy.decision')).toMatchObject({ verdict: 'deny', ruleId: 'commands.unmatched', program: 'npx' })
  })

  it('names only the program of a refused command, never its arguments or a path (ADR-0159)', async () => {
    const policy = autonomousPolicy()
    policy.permissions.unmatched = 'deny'
    const { events } = await ask(['/usr/bin/curl -H "Authorization: Bearer sk-secret" https://x.test', 'node -e "1"'], policy, [], 'manual', access('allowed', ['npm test']))
    const decisions = events.filter((e) => e.type === 'policy.decision') as { program?: string }[]
    expect(decisions.map((d) => d.program)).toEqual(['curl', 'node'])
    expect(JSON.stringify(events)).not.toContain('sk-secret')
  })

  it('still asks a person about an ask-first command', async () => {
    const { provider, gates } = await ask(['git push origin main'], autonomousPolicy(), [{ action: 'reject', reason: 'no' }])
    expect(gates).toEqual(['command'])
    expect(provider.answers).toEqual([{ allow: false, reason: 'no' }])
  })

  it('refuses an ask-first command when nobody is there', async () => {
    const { provider, gates, events } = await ask(['git push origin main'], autonomousPolicy(), [], 'schedule')
    expect(gates).toEqual([])
    expect(provider.answers).toMatchObject([{ allow: false }])
    expect(events.find((e) => e.type === 'policy.decision')).toMatchObject({ verdict: 'deny', ruleId: 'unattended.ask-first' })
  })

  it('remembers "always allow" for the run, but only when the policy says so, and never for an ask-first command', async () => {
    const guarded = autonomousPolicy()
    guarded.permissions.unmatched = 'ask'
    const first = await ask(['make a', 'make a', 'make b'], guarded, [{ action: 'approve', always: true }, { action: 'approve' }])
    expect(first.gates).toEqual(['command', 'command']) // `make a` once, then `make b`; the second `make a` was remembered
    expect(first.provider.answers).toEqual([{ allow: true }, { allow: true }, { allow: true }])

    const off = autonomousPolicy()
    off.permissions.unmatched = 'ask'
    off.permissions.allowAlways = 'off'
    const second = await ask(['make a', 'make a'], off, [{ action: 'approve', always: true }])
    expect(second.gates).toEqual(['command', 'command'])

    const push = await ask(['git push', 'git push'], guarded, [{ action: 'approve', always: true }])
    expect(push.gates).toEqual(['command', 'command'])
  })

  it('leaves a run with no policy exactly as it was: a person is asked', async () => {
    const { provider, gates, events } = await ask(['make build'], supervisedPolicy())
    expect(gates).toEqual(['command'])
    expect(provider.answers).toEqual([{ allow: true }])
    expect(events.some((e) => e.type === 'policy.decision')).toBe(false)
  })
})
