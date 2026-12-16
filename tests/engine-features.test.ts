import { describe, expect, it } from 'vitest'
import type { ApprovalDecision } from '../src/shared/api'
import type { Run, StepRun } from '../src/shared/domain'
import { executeRun, MAX_REJECT_RETRIES, type EngineEvent, type EngineHost } from '../src/core/engine/engine'
import type { CommandRequest, CommandResult } from '../src/core/exec'
import { AppError } from '../src/core/errors'
import type { Chunk, ModelProvider } from '../src/core/providers/types'
import { factory, host, run, scripted, step } from './engine-helpers'

const go = (r: Run, h: EngineHost, extra: Partial<Parameters<typeof executeRun>[0]> = {}) =>
  executeRun({ run: r, host: h, signal: new AbortController().signal, retryDelayMs: 1, ...extra })

const PRICE = { '*': { inputPerMTok: 100_000, outputPerMTok: 100_000 } } // 15 tokens per call => $1.50 per call
const withPricing = (h: EngineHost): EngineHost => ({
  ...h,
  resolveProvider: async (sel, f) => ({ ...(await h.resolveProvider(sel, f)), pricing: PRICE })
})

const stepRun = (r: Run, path: string) => r.stepRuns.find((s) => s.path === path)

describe('cost and budget', () => {
  it('prices steps with the resolved provider pricing and sums into the run', async () => {
    const provider = scripted(() => 'x')
    const { h } = host(provider)
    const r = run(factory([step({ id: 'a', prompt: 'a' }), step({ id: 'b', prompt: 'b' })]))
    await go(r, withPricing(h))
    expect(stepRun(r, 'a')?.usage?.costUsd).toBeCloseTo(1.5)
    expect(r.usage.costUsd).toBeCloseTo(3)
  })

  it('leaves cost undefined when nothing is priced', async () => {
    const r = run(factory([step({ id: 'a', prompt: 'a' })]))
    await go(r, host(scripted(() => 'x')).h)
    expect(r.usage).toEqual({ inputTokens: 10, outputTokens: 5 })
    expect('costUsd' in r.usage).toBe(false)
    expect(stepRun(r, 'a')?.usage?.costUsd).toBeUndefined()
  })

  it('uses the exact model price before the "*" fallback', async () => {
    const provider = scripted(() => 'x')
    const { h } = host(provider)
    const priced: EngineHost = {
      ...h,
      resolveProvider: async () => ({
        provider, providerId: 'p', providerName: 'P', model: 'cheap',
        pricing: { cheap: { inputPerMTok: 0, outputPerMTok: 0 }, '*': { inputPerMTok: 1e6, outputPerMTok: 1e6 } }
      })
    }
    const r = run(factory([step({ id: 'a', prompt: 'a' })]))
    await go(r, priced)
    expect(r.usage.costUsd).toBe(0)
  })

  it('stops the run as failed when the cost budget is exceeded, before the next step starts', async () => {
    const provider = scripted(() => 'x')
    const r = run(factory([step({ id: 'a', prompt: 'a' }), step({ id: 'b', prompt: 'b' }), step({ id: 'c', prompt: 'c' })], { budget: { maxCostUsd: 2 } }))
    await go(r, withPricing(host(provider).h))
    expect(r.status).toBe('failed')
    expect(r.error).toBe('Budget exceeded: $3.00 of $2.00')
    expect(provider.requests).toHaveLength(2) // c never started
    expect(r.stepRuns.map((s) => s.status)).toEqual(['succeeded', 'succeeded']) // finished steps keep their output
  })

  it('checks the budget before starting a step', async () => {
    const provider = scripted(() => 'x')
    const r = run(factory([step({ id: 'a', prompt: 'a' }), step({ id: 'b', prompt: 'b' })], { budget: { maxCostUsd: 1 } }))
    await go(r, withPricing(host(provider).h))
    expect(r.error).toMatch(/^Budget exceeded: \$1\.50 of \$1\.00/)
    expect(provider.requests).toHaveLength(1)
  })

  it('stops a run at a daily limit frozen on it, even when the factory budget is higher (ADR-0058)', async () => {
    const provider = scripted(() => 'x')
    const r = { ...run(factory([step({ id: 'a', prompt: 'a' }), step({ id: 'b', prompt: 'b' })], { budget: { maxTokens: 1000 } })), dailyLimits: { all: { maxTokens: 20 } } }
    await go(r, host(provider).h)
    expect(r.status).toBe('failed')
    expect(r.error).toBe('Budget exceeded: 30 tokens is over the daily token limit for all providers of 20 tokens')
    expect(provider.requests).toHaveLength(2)
  })

  it("stops a run at a provider's daily limit, counting only that provider's steps", async () => {
    const provider = scripted(() => 'x')
    const limited = { ...run(factory([step({ id: 'a', prompt: 'a' }), step({ id: 'b', prompt: 'b' })])), dailyLimits: { providers: { fake: { name: 'Fake', maxCostUsd: 2 } } } }
    await go(limited, withPricing(host(provider).h))
    expect(limited.error).toBe("Budget exceeded: USD 3.00 is over Fake's daily budget of USD 2.00")
    const other = { ...run(factory([step({ id: 'a', prompt: 'a' }), step({ id: 'b', prompt: 'b' })])), dailyLimits: { providers: { elsewhere: { name: 'Elsewhere', maxCostUsd: 0.01 } } } }
    await go(other, withPricing(host(scripted(() => 'x')).h))
    expect(other.status).toBe('succeeded')
  })

  it('enforces a token budget', async () => {
    const provider = scripted(() => 'x')
    const r = run(factory([step({ id: 'a', prompt: 'a' }), step({ id: 'b', prompt: 'b' })], { budget: { maxTokens: 20 } }))
    await go(r, host(provider).h)
    expect(r.status).toBe('failed')
    expect(r.error).toBe('Budget exceeded: 30 of 20 tokens')
  })

  it('does not enforce a cost budget when there is no pricing', async () => {
    const r = run(factory([step({ id: 'a', prompt: 'a' }), step({ id: 'b', prompt: 'b' })], { budget: { maxCostUsd: 0.0001 } }))
    await go(r, host(scripted(() => 'x')).h)
    expect(r.status).toBe('succeeded')
  })
})

describe('command steps', () => {
  const cmd = (extra: Partial<ReturnType<typeof step>> = {}) =>
    step({ id: 'cmd', prompt: '', kind: 'command', command: 'npm test', ...extra })
  const withProject = { context: { projectPath: '/proj', include: [], exclude: [], maxBytes: 60_000, includeTree: true } }

  const runner = (result: Partial<CommandResult> = {}) => {
    const calls: { command: string; options: CommandRequest }[] = []
    const runCommand: EngineHost['runCommand'] = async (command, options) => {
      calls.push({ command, options })
      options.onData?.('line one\n')
      return { exitCode: 0, output: 'line one\n', timedOut: false, ...result }
    }
    return { calls, runCommand }
  }

  it('always pauses at a before gate unless the factory trusts commands', async () => {
    const approvals: EngineEvent[] = []
    const { calls, runCommand } = runner()
    const { h } = host(scripted(() => 'x'), {
      runCommand,
      emit: (e) => void approvals.push(e),
      requestApproval: async () => ({ action: 'approve' })
    })
    const r = run(factory([cmd()], withProject))
    await go(r, h)
    const requested = approvals.find((e) => e.type === 'approval.requested')
    expect(requested).toMatchObject({ type: 'approval.requested', gate: 'before', path: 'cmd' })
    expect(requested && 'step' in requested && requested.step.command).toBe('npm test')
    expect(calls).toHaveLength(1)

    const trusted: EngineEvent[] = []
    const t = host(scripted(() => 'x'), { runCommand: runner().runCommand, emit: (e) => void trusted.push(e) })
    await go(run(factory([cmd()], { ...withProject, trustCommands: true })), t.h)
    expect(trusted.some((e) => e.type === 'approval.requested')).toBe(false)
  })

  it('does not run the command when the gate is rejected', async () => {
    const { calls, runCommand } = runner()
    const { h } = host(scripted(() => 'x'), { runCommand, requestApproval: async () => ({ action: 'reject', reason: 'nope' }) })
    const r = run(factory([cmd()], withProject))
    await go(r, h)
    expect(r.status).toBe('cancelled')
    expect(calls).toHaveLength(0)
  })

  it('never renders the command text as a template and records it for audit', async () => {
    const { calls, runCommand } = runner()
    const provider = scripted(() => '$(rm -rf /); {{input}}')
    const { h } = host(provider, { runCommand })
    const f = factory(
      [step({ id: 'gen', prompt: 'g' }), cmd({ command: 'echo {{previous}} {{input}} {{steps.gen.output}}' })],
      { ...withProject, trustCommands: true }
    )
    const r = run(f)
    await go(r, h)
    expect(calls[0]?.command).toBe('echo {{previous}} {{input}} {{steps.gen.output}}')
    expect(stepRun(r, 'cmd')?.command).toBe('echo {{previous}} {{input}} {{steps.gen.output}}')
    expect(stepRun(r, 'cmd')?.prompt).toBe('echo {{previous}} {{input}} {{steps.gen.output}}')
  })

  it('uses the project folder as cwd, the step timeout, and needs no provider', async () => {
    const { calls, runCommand } = runner()
    let resolved = 0
    const { h } = host(scripted(() => 'x'), { runCommand, resolveProvider: async () => (resolved++, Promise.reject(new Error('no provider'))) })
    const r = run(factory([cmd({ timeoutSec: 7 })], { ...withProject, trustCommands: true }))
    await go(r, h)
    expect(r.status).toBe('succeeded')
    expect(resolved).toBe(0)
    expect(calls[0]?.options.cwd).toBe('/proj')
    expect(calls[0]?.options.timeoutMs).toBe(7000)
    expect(stepRun(r, 'cmd')?.usage).toBeUndefined()
    expect(r.usage).toEqual({ inputTokens: 0, outputTokens: 0 })
  })

  it('outputs the captured text followed by an exit line, and streams deltas', async () => {
    const { runCommand } = runner({ exitCode: 0, output: 'line one\n' })
    const { h, events } = host(scripted(() => 'x'), { runCommand })
    const r = run(factory([cmd()], { ...withProject, trustCommands: true }))
    await go(r, h)
    expect(stepRun(r, 'cmd')?.output).toBe('line one\nexit code: 0')
    expect(stepRun(r, 'cmd')?.exitCode).toBe(0)
    const streamed = events.filter((e): e is Extract<EngineEvent, { type: 'step.delta' }> => e.type === 'step.delta').map((e) => e.text).join('')
    expect(streamed).toBe('line one\nexit code: 0')
  })

  it('adds a newline before the exit line when the output has none', async () => {
    const { runCommand } = runner({ exitCode: 0, output: 'no newline' })
    const r = run(factory([cmd()], { ...withProject, trustCommands: true }))
    await go(r, host(scripted(() => 'x'), { runCommand }).h)
    expect(stepRun(r, 'cmd')?.output).toBe('no newline\nexit code: 0')
  })

  it('fails the step on a non-zero exit but keeps the output', async () => {
    const { runCommand } = runner({ exitCode: 2, output: 'boom\n' })
    const r = run(factory([cmd()], { ...withProject, trustCommands: true }))
    await go(r, host(scripted(() => 'x'), { runCommand }).h)
    expect(r.status).toBe('failed')
    expect(r.error).toBe('Command exited with code 2')
    expect(stepRun(r, 'cmd')).toMatchObject({ status: 'failed', exitCode: 2, output: 'boom\nexit code: 2' })
  })

  it('succeeds with the exit line when allowFailure is set', async () => {
    const { runCommand } = runner({ exitCode: 1, output: 'FAIL\n' })
    const r = run(factory([cmd({ allowFailure: true }), step({ id: 'after', prompt: 'saw {{previous}}' })], { ...withProject, trustCommands: true }))
    await go(r, host(scripted((q) => q.prompt), { runCommand }).h)
    expect(r.status).toBe('succeeded')
    expect(stepRun(r, 'after')?.output).toBe('saw FAIL\nexit code: 1')
  })

  it('reports a timeout, and fails unless allowFailure', async () => {
    const { runCommand } = runner({ exitCode: null, output: 'partial', timedOut: true })
    const failing = run(factory([cmd({ timeoutSec: 3 })], { ...withProject, trustCommands: true }))
    await go(failing, host(scripted(() => 'x'), { runCommand }).h)
    expect(failing.status).toBe('failed')
    expect(failing.error).toBe('Command timed out after 3s')
    const tolerated = run(factory([cmd({ timeoutSec: 3, allowFailure: true })], { ...withProject, trustCommands: true }))
    await go(tolerated, host(scripted(() => 'x'), { runCommand }).h)
    expect(tolerated.status).toBe('succeeded')
    expect(stepRun(tolerated, 'cmd')?.output).toBe('partial\ntimed out after 3s')
  })

  it('fails clearly without a project folder or command', async () => {
    const noProject = run(factory([cmd()], { trustCommands: true }))
    await go(noProject, host(scripted(() => 'x')).h)
    expect(noProject.status).toBe('failed')
    expect(noProject.error).toMatch(/needs a project folder/)
    const empty = run(factory([cmd({ command: '  ' })], { ...withProject, trustCommands: true }))
    await go(empty, host(scripted(() => 'x')).h)
    expect(empty.error).toMatch(/has no command/)
  })

  it('cancels a running command through the abort signal', async () => {
    const controller = new AbortController()
    const runCommand: EngineHost['runCommand'] = (_c, o) =>
      new Promise((resolve) => o.signal.addEventListener('abort', () => resolve({ exitCode: null, output: 'cut', timedOut: false })))
    const r = run(factory([cmd()], { ...withProject, trustCommands: true }))
    const done = executeRun({ run: r, host: host(scripted(() => 'x'), { runCommand }).h, signal: controller.signal })
    await new Promise((res) => setTimeout(res, 10))
    controller.abort()
    await done
    expect(r.status).toBe('cancelled')
    expect(stepRun(r, 'cmd')?.output).toBe('cut')
  })

  it('drives a test → fix loop that ends when the tests pass', async () => {
    let testRuns = 0
    const runCommand: EngineHost['runCommand'] = async () => {
      testRuns++
      return { exitCode: testRuns < 3 ? 1 : 0, output: `run ${testRuns}\n`, timedOut: false }
    }
    const provider = scripted((q) => `fixed using: ${q.prompt.split('\n')[0]}`)
    const f = factory(
      [
        step({ id: 'test', prompt: '', kind: 'command', command: 'npm test', allowFailure: true }),
        step({
          id: 'fixloop', prompt: '', kind: 'loop', maxIterations: 5, stopWhen: 'exit code: 0',
          steps: [
            step({ id: 'fix', prompt: 'fix: {{previous}}', kind: 'refine' }),
            step({ id: 'retest', prompt: '', kind: 'command', command: 'npm test', allowFailure: true })
          ]
        })
      ],
      { ...withProject, trustCommands: true }
    )
    const r = run(f)
    await go(r, host(provider, { runCommand }).h)
    expect(r.status).toBe('succeeded')
    expect(testRuns).toBe(3) // initial + 2 re-runs; the second re-run passed
    expect(stepRun(r, 'fixloop#2/retest')?.output).toContain('exit code: 0')
    expect(stepRun(r, 'fixloop#3/retest')).toBeUndefined()
  })
})

describe('conditional steps', () => {
  const when = (value: string, op: 'contains' | 'not-contains' | 'matches' = 'contains', source = 'previous') => ({ source, op, value })

  it('skips a step whose condition is false and keeps going', async () => {
    const provider = scripted((q) => (q.prompt === 'a' ? 'All GOOD' : 'ran'))
    const { h, events } = host(provider)
    const r = run(factory([step({ id: 'a', prompt: 'a' }), step({ id: 'b', prompt: 'b', when: when('error') }), step({ id: 'c', prompt: 'c {{previous}}' })]))
    await go(r, h)
    expect(r.status).toBe('succeeded')
    expect(stepRun(r, 'b')).toMatchObject({ status: 'skipped' })
    expect(stepRun(r, 'b')?.skipReason).toMatch(/Condition not met/)
    expect(stepRun(r, 'c')?.prompt).toBe('c All GOOD') // a skipped step does not change `previous`
    expect(events.filter((e) => e.type === 'step.finished' && e.step.status === 'skipped')).toHaveLength(1)
    expect(provider.requests.map((q) => q.prompt)).toEqual(['a', 'c All GOOD'])
  })

  it('supports contains (case-insensitive), not-contains and matches', async () => {
    const mk = (w: ReturnType<typeof when>) => run(factory([step({ id: 'a', prompt: 'a' }), step({ id: 'b', prompt: 'b', when: w })]))
    const status = async (w: ReturnType<typeof when>) => {
      const r = mk(w)
      await go(r, host(scripted(() => 'Hello World 42')).h)
      return stepRun(r, 'b')?.status
    }
    expect(await status(when('hello world'))).toBe('succeeded')
    expect(await status(when('nope'))).toBe('skipped')
    expect(await status(when('nope', 'not-contains'))).toBe('succeeded')
    expect(await status(when('hello', 'not-contains'))).toBe('skipped')
    expect(await status(when('world \\d+$', 'matches'))).toBe('succeeded')
    expect(await status(when('^world', 'matches'))).toBe('skipped')
  })

  it('reads a step id as the source', async () => {
    const provider = scripted((q) => (q.prompt === 'a' ? 'alpha-result' : q.prompt === 'b' ? 'beta' : 'c ran'))
    const r = run(factory([step({ id: 'a', prompt: 'a' }), step({ id: 'b', prompt: 'b' }), step({ id: 'c', prompt: 'c', when: when('alpha', 'contains', 'a') })]))
    await go(r, host(provider).h)
    expect(stepRun(r, 'c')?.status).toBe('succeeded')
  })

  it('treats an unknown source as false, with a reason', async () => {
    const r = run(factory([step({ id: 'a', prompt: 'a' }), step({ id: 'b', prompt: 'b', when: when('x', 'contains', 'ghost') })]))
    await go(r, host(scripted(() => 'x')).h)
    expect(r.status).toBe('succeeded')
    expect(stepRun(r, 'b')).toMatchObject({ status: 'skipped' })
    expect(stepRun(r, 'b')?.skipReason).toContain('ghost')
  })

  it('fails the step with a clear message on an invalid regex', async () => {
    const r = run(factory([step({ id: 'a', prompt: 'a' }), step({ id: 'b', prompt: 'b', when: when('([', 'matches') })]))
    await go(r, host(scripted(() => 'x')).h)
    expect(r.status).toBe('failed')
    expect(r.error).toMatch(/Condition regex "\(\[" is invalid/)
    expect(stepRun(r, 'b')?.status).toBe('failed')
  })

  it('refuses regexes with catastrophic nested repetition', async () => {
    const r = run(factory([step({ id: 'a', prompt: 'a' }), step({ id: 'b', prompt: 'b', when: when('(a+)+$', 'matches') })]))
    await go(r, host(scripted(() => 'aaaaaaaaaaaaaaaaaaaaaaaa!')).h)
    expect(r.status).toBe('failed')
    expect(r.error).toMatch(/nested repetition/)
  })

  it('applies to loops and parallel groups', async () => {
    const provider = scripted(() => 'plain')
    const r = run(
      factory([
        step({ id: 'a', prompt: 'a' }),
        step({ id: 'l', prompt: '', kind: 'loop', maxIterations: 2, when: when('zzz'), steps: [step({ id: 'in', prompt: 'in' })] }),
        step({ id: 'g', prompt: '', kind: 'parallel', when: when('zzz'), steps: [step({ id: 'k', prompt: 'k' })] })
      ])
    )
    await go(r, host(provider).h)
    expect(r.status).toBe('succeeded')
    expect(stepRun(r, 'l')?.status).toBe('skipped')
    expect(stepRun(r, 'g')?.status).toBe('skipped')
    expect(provider.requests).toHaveLength(1)
  })

  it('records a disabled step as skipped with a reason', async () => {
    const r = run(factory([step({ id: 'a', prompt: 'a', disabled: true }), step({ id: 'b', prompt: 'b' })]))
    await go(r, host(scripted(() => 'x')).h)
    expect(stepRun(r, 'a')?.skipReason).toBe('Step is disabled.')
  })
})

describe('parallel steps', () => {
  const group = (children: ReturnType<typeof step>[], extra: Partial<ReturnType<typeof step>> = {}) =>
    step({ id: 'grp', title: 'Group', prompt: '', kind: 'parallel', steps: children, ...extra })

  /** A provider that answers only once `n` calls are in flight, which proves concurrency. */
  function barrier(n: number, answer: (prompt: string) => string = (p) => `out:${p}`): ModelProvider & { peak: number } {
    let inFlight = 0
    const gateOpen = new Promise<void>((resolve) => {
      const timer = setInterval(() => inFlight >= n && (clearInterval(timer), resolve()), 2)
      setTimeout(() => (clearInterval(timer), resolve()), 1500)
    })
    const provider = {
      id: 'b', name: 'B', peak: 0,
      async *generate(req): AsyncGenerator<Chunk> {
        inFlight++
        provider.peak = Math.max(provider.peak, inFlight)
        await gateOpen
        yield { type: 'text', text: answer(req.prompt) }
        yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } }
      }
    } as ModelProvider & { peak: number }
    return provider
  }

  it('runs children concurrently with unique paths and joins their outputs in declaration order', async () => {
    const provider = barrier(3)
    const r = run(
      factory([
        step({ id: 'seed', prompt: 'seed' }),
        group([step({ id: 'sec', title: 'Security', prompt: 'S {{previous}}' }), step({ id: 'perf', title: 'Perf', prompt: 'P {{previous}}' }), step({ id: 'mnt', title: 'Maint', prompt: 'M {{previous}}' })]),
        step({ id: 'after', prompt: 'prev={{previous}}', when: { source: 'previous', op: 'contains', value: '### Perf' } })
      ])
    )
    await go(r, host(provider).h)
    expect(r.status).toBe('succeeded')
    expect(provider.peak).toBeGreaterThanOrEqual(3)
    expect(r.stepRuns.map((s) => s.path)).toEqual(expect.arrayContaining(['grp', 'grp/sec', 'grp/perf', 'grp/mnt']))
    expect(stepRun(r, 'grp')?.kind).toBe('parallel')
    const out = stepRun(r, 'grp')?.output
    expect(out).toBe('### Security\nout:S out:seed\n\n### Perf\nout:P out:seed\n\n### Maint\nout:M out:seed')
    expect(stepRun(r, 'after')?.prompt).toBe(`prev=${out}`) // group output becomes `previous`
  })

  it('shows every child the `previous` from when the group started', async () => {
    const provider = scripted((q) => (q.prompt === 'seed' ? 'S0' : q.prompt))
    const r = run(factory([step({ id: 'seed', prompt: 'seed' }), group([step({ id: 'x', prompt: 'x:{{previous}}' }), step({ id: 'y', prompt: 'y:{{previous}}' })])]))
    await go(r, host(provider).h)
    expect(stepRun(r, 'grp/x')?.output).toBe('x:S0')
    expect(stepRun(r, 'grp/y')?.output).toBe('y:S0')
  })

  it('records each child output under its id for later steps', async () => {
    const provider = scripted((q) => `R(${q.prompt})`)
    const r = run(factory([group([step({ id: 'x', prompt: 'x' }), step({ id: 'y', prompt: 'y' })]), step({ id: 'z', prompt: '{{steps.x.output}}|{{steps.y.output}}|{{steps.grp.output}}' })]))
    await go(r, host(provider).h)
    expect(stepRun(r, 'z')?.prompt).toBe('R(x)|R(y)|### x\nR(x)\n\n### y\nR(y)')
  })

  it('cancels siblings when one child fails and fails the group with the first error', async () => {
    const provider: ModelProvider = {
      id: 'f', name: 'F',
      async *generate(req): AsyncGenerator<Chunk> {
        if (req.prompt === 'bad') {
          await new Promise((res) => setTimeout(res, 10))
          throw new AppError('child exploded', 'unknown')
        }
        yield { type: 'text', text: 'started' }
        await new Promise<void>((_, reject) => req.signal.addEventListener('abort', () => reject(new AppError('Cancelled', 'cancelled'))))
      }
    }
    const r = run(factory([group([step({ id: 'slow', prompt: 'slow' }), step({ id: 'bad', prompt: 'bad' })]), step({ id: 'never', prompt: 'never' })]))
    await go(r, host(provider).h)
    expect(r.status).toBe('failed')
    expect(r.error).toBe('child exploded')
    expect(stepRun(r, 'grp')).toMatchObject({ status: 'failed', error: 'child exploded' })
    expect(stepRun(r, 'grp/bad')?.status).toBe('failed')
    expect(stepRun(r, 'grp/slow')).toMatchObject({ status: 'cancelled' })
    expect(stepRun(r, 'grp/slow')?.error).toMatch(/parallel group/)
    expect(stepRun(r, 'never')).toBeUndefined()
  })

  it('cancels every child when the run is cancelled', async () => {
    const controller = new AbortController()
    const provider: ModelProvider = {
      id: 'w', name: 'W',
      async *generate(req): AsyncGenerator<Chunk> {
        yield { type: 'text', text: 'hi' }
        await new Promise<void>((_, reject) => req.signal.addEventListener('abort', () => reject(new AppError('Cancelled', 'cancelled'))))
      }
    }
    const r = run(factory([group([step({ id: 'x', prompt: 'x' }), step({ id: 'y', prompt: 'y' })])]))
    const done = executeRun({ run: r, host: host(provider).h, signal: controller.signal })
    await new Promise((res) => setTimeout(res, 20))
    controller.abort()
    await done
    expect(r.status).toBe('cancelled')
    expect(r.error).toBe('Cancelled by user')
    expect(r.stepRuns.map((s) => s.status)).toEqual(['cancelled', 'cancelled', 'cancelled'])
  })

  it('supports gates inside children; the run is awaiting approval until the last one closes', async () => {
    const pending = new Map<string, (d: ApprovalDecision) => void>()
    const statuses: string[] = []
    const r = run(factory([group([step({ id: 'x', prompt: 'x', gate: 'after' }), step({ id: 'y', prompt: 'y', gate: 'after' })])]))
    const { h } = host(scripted((q) => q.prompt), {
      requestApproval: (path) => new Promise((resolve) => pending.set(path, resolve)),
      emit: (e) => {
        if (e.type === 'approval.requested' || e.type === 'approval.resolved') statuses.push(`${e.type}:${r.status}`)
      }
    })
    const done = go(r, h)
    await waitUntil(() => pending.size === 2)
    expect(r.status).toBe('awaiting-approval')
    pending.get('grp/x')?.({ action: 'approve', editedOutput: 'X!' })
    await waitUntil(() => statuses.some((s) => s.startsWith('approval.resolved')))
    expect(r.status).toBe('awaiting-approval') // y still waiting
    pending.get('grp/y')?.({ action: 'approve' })
    await done
    expect(r.status).toBe('succeeded')
    expect(stepRun(r, 'grp')?.output).toBe('### x\nX!\n\n### y\ny')
  })

  it('cancels a sibling that waits at a gate when another child fails', async () => {
    const provider = scripted((q) => (q.prompt === 'bad' ? new AppError('nope', 'unknown') : 'ok'))
    let aborted = false
    const { h } = host(provider, {
      requestApproval: (_p, _g, signal) => new Promise((_, reject) => signal?.addEventListener('abort', () => ((aborted = true), reject(new AppError('Cancelled', 'cancelled'))))),
    })
    const r = run(factory([group([step({ id: 'wait', prompt: 'w', gate: 'before' }), step({ id: 'bad', prompt: 'bad' })])]))
    await go(r, h)
    expect(r.status).toBe('failed')
    expect(aborted).toBe(true)
    expect(stepRun(r, 'grp/wait')?.status).toBe('cancelled')
    expect(r.status).not.toBe('awaiting-approval')
  })

  it('aggregates usage and cost across children', async () => {
    const r = run(factory([group([step({ id: 'x', prompt: 'x' }), step({ id: 'y', prompt: 'y' })])]))
    await go(r, withPricing(host(scripted(() => 'ok')).h))
    expect(r.usage.inputTokens).toBe(20)
    expect(r.usage.costUsd).toBeCloseTo(3)
    expect(stepRun(r, 'grp')?.usage).toMatchObject({ inputTokens: 20, outputTokens: 10 })
    expect(stepRun(r, 'grp')?.usage?.costUsd).toBeCloseTo(3)
  })

  it('skips children with a false condition and loops nested in a group', async () => {
    const provider = scripted(() => 'ok')
    const r = run(
      factory([
        group([
          step({ id: 'x', prompt: 'x' }),
          step({ id: 'cond', prompt: 'c', when: { source: 'previous', op: 'contains', value: 'nope' } }),
          step({ id: 'inner', prompt: '', kind: 'loop', steps: [step({ id: 'z', prompt: 'z' })] })
        ])
      ])
    )
    await go(r, host(provider).h)
    expect(r.status).toBe('succeeded')
    expect(stepRun(r, 'grp/cond')?.status).toBe('skipped')
    expect(stepRun(r, 'grp/inner')).toMatchObject({ status: 'skipped' })
    expect(provider.requests).toHaveLength(1)
    expect(stepRun(r, 'grp')?.output).toBe('### x\nok')
  })

  it('keeps one consistent event stream under concurrent emits', async () => {
    const provider = barrier(4, (p) => p.repeat(20))
    const { h, events } = host(provider)
    const r = run(factory([group(['a', 'b', 'c', 'd'].map((id) => step({ id, prompt: id })))]))
    await go(r, h)
    for (const id of ['a', 'b', 'c', 'd']) {
      const pathOf = (e: EngineEvent) => ('step' in e ? e.step.path : 'path' in e ? e.path : '')
      const mine = events.filter((e) => pathOf(e) === `grp/${id}`).map((e) => e.type)
      expect(mine[0]).toBe('step.started')
      expect(mine.at(-1)).toBe('step.finished')
    }
  })
})

describe('reject with feedback', () => {
  const decisions = (...list: ApprovalDecision[]) => async () => list.shift() ?? ({ action: 'approve' } as ApprovalDecision)

  it('re-runs the step with {{feedback}} and {{rejected}}', async () => {
    const provider = scripted((q, n) => `draft${n} <- ${q.prompt}`)
    const { h, events } = host(provider, { requestApproval: decisions({ action: 'reject', retry: true, reason: 'too short' }, { action: 'approve' }) })
    const r = run(factory([step({ id: 'a', prompt: 'Write: {{feedback}}|{{rejected}}', gate: 'after' })]))
    await go(r, h)
    expect(r.status).toBe('succeeded')
    expect(provider.requests.map((q) => q.prompt)).toEqual(['Write: |', 'Write: too short|draft1 <- Write: |'])
    expect(stepRun(r, 'a')).toMatchObject({ retries: 1, status: 'succeeded' })
    expect(stepRun(r, 'a')?.output).toMatch(/^draft2/)
    const resolved = events.filter((e) => e.type === 'approval.resolved')
    expect(resolved[0]).toMatchObject({ action: 'reject', retry: true, reason: 'too short' })
    expect(resolved[1]).toMatchObject({ action: 'approve' })
    expect(events.filter((e) => e.type === 'step.started')).toHaveLength(2) // one marker per attempt
  })

  it('appends the feedback block automatically when the prompt does not mention it', async () => {
    const provider = scripted(() => 'v')
    const { h } = host(provider, { requestApproval: decisions({ action: 'reject', retry: true, reason: 'add tests' }) })
    const r = run(factory([step({ id: 'a', prompt: 'Do it', gate: 'after' })]))
    await go(r, h)
    expect(provider.requests[0]?.prompt).toBe('Do it')
    expect(provider.requests[1]?.prompt).toBe('Do it\n\nReviewer feedback on the previous attempt:\nadd tests\n\nPrevious attempt:\nv')
  })

  it('does not double-append when only one of the variables is used', async () => {
    const provider = scripted(() => 'v')
    const { h } = host(provider, { requestApproval: decisions({ action: 'reject', retry: true, reason: 'r' }) })
    const r = run(factory([step({ id: 'a', prompt: 'Do it. Notes: {{feedback}}', gate: 'after' })]))
    await go(r, h)
    expect(provider.requests[1]?.prompt).toBe('Do it. Notes: r')
  })

  it('treats rendered feedback as data, never as template syntax', async () => {
    const provider = scripted(() => '{{input}}')
    const { h } = host(provider, { requestApproval: decisions({ action: 'reject', retry: true, reason: '{{files}}' }) })
    const r = run(factory([step({ id: 'a', prompt: 'x', gate: 'after' })]), 'SECRET-INPUT')
    await go(r, h)
    expect(provider.requests[1]?.prompt).toContain('{{files}}')
    expect(provider.requests[1]?.prompt).not.toContain('FILES')
  })

  it('fails with a clear message after 5 retries', async () => {
    const provider = scripted(() => 'v')
    const { h } = host(provider, { requestApproval: async () => ({ action: 'reject', retry: true, reason: 'again' }) })
    const r = run(factory([step({ id: 'a', prompt: 'a', gate: 'after' })]))
    await go(r, h)
    expect(provider.requests).toHaveLength(MAX_REJECT_RETRIES + 1)
    expect(r.status).toBe('failed')
    expect(r.error).toMatch(/rejected 6 times/)
    expect(stepRun(r, 'a')).toMatchObject({ status: 'failed', retries: MAX_REJECT_RETRIES })
  })

  it('accumulates usage and cost from every attempt', async () => {
    const provider = scripted(() => 'v')
    const { h } = host(provider, { requestApproval: decisions({ action: 'reject', retry: true }, { action: 'reject', retry: true }) })
    const r = run(factory([step({ id: 'a', prompt: 'a', gate: 'after' })]))
    await go(r, withPricing(h))
    expect(stepRun(r, 'a')?.usage?.inputTokens).toBe(30)
    expect(r.usage.inputTokens).toBe(30)
    expect(r.usage.costUsd).toBeCloseTo(4.5)
  })

  it('keeps today\'s behaviour for a plain reject and for a retry request at a before gate', async () => {
    const provider = scripted(() => 'v')
    const plain = run(factory([step({ id: 'a', prompt: 'a', gate: 'after' })]))
    await go(plain, host(provider, { requestApproval: async () => ({ action: 'reject', reason: 'no' }) }).h)
    expect(plain.status).toBe('cancelled')
    expect(provider.requests).toHaveLength(1)

    const before = run(factory([step({ id: 'a', prompt: 'a', gate: 'before' })]))
    const { h, events } = host(provider, { requestApproval: async () => ({ action: 'reject', retry: true, reason: 'x' }) })
    await go(before, h)
    expect(before.status).toBe('cancelled')
    expect(provider.requests).toHaveLength(1) // still the one from the plain run: nothing new was generated
    expect(events.find((e) => e.type === 'approval.resolved')).toMatchObject({ retry: false })
  })

  it('budget applies across retries', async () => {
    const provider = scripted(() => 'v')
    const { h } = host(provider, { requestApproval: async () => ({ action: 'reject', retry: true, reason: 'again' }) })
    const r = run(factory([step({ id: 'a', prompt: 'a', gate: 'after' })], { budget: { maxCostUsd: 2 } }))
    await go(r, withPricing(h))
    expect(r.status).toBe('failed')
    expect(r.error).toMatch(/Budget exceeded/)
    expect(provider.requests).toHaveLength(2)
  })
})

describe('resume (seeded runs)', () => {
  const done = (path: string, extra: Partial<StepRun> = {}): StepRun => ({
    path, stepId: path.split('/').pop() as string, title: path, kind: 'custom', status: 'succeeded', output: `old-${path}`,
    usage: { inputTokens: 100, outputTokens: 100 }, ...extra
  })

  it('copies succeeded steps, restores outputs/previous and continues at the first unfinished step', async () => {
    const provider = scripted((q) => `new:${q.prompt}`)
    const f = factory([step({ id: 'a', prompt: 'a' }), step({ id: 'b', prompt: 'b {{steps.a.output}} / {{previous}}' }), step({ id: 'c', prompt: 'c {{previous}}' })])
    const r = run(f)
    const { h, events } = host(provider)
    await go(r, h, { seed: [done('a'), done('b'), { ...done('c'), status: 'failed', output: '' }] })
    expect(r.status).toBe('succeeded')
    expect(provider.requests.map((q) => q.prompt)).toEqual(['c old-b'])
    expect(r.stepRuns.map((s) => s.path)).toEqual(['a', 'b', 'c'])
    expect(stepRun(r, 'a')?.output).toBe('old-a')
    expect(stepRun(r, 'c')?.output).toBe('new:c old-b')
    // usage of reused steps is not re-added
    expect(r.usage).toEqual({ inputTokens: 10, outputTokens: 5 })
    // the UI learns about reused steps through events
    expect(events.filter((e) => e.type === 'step.finished').map((e) => (e as { step: StepRun }).step.path)).toEqual(['a', 'b', 'c'])
  })

  it('restores outputs so later {{steps.x.output}} references work', async () => {
    const provider = scripted((q) => q.prompt)
    const r = run(factory([step({ id: 'a', prompt: 'a' }), step({ id: 'b', prompt: 'b' }), step({ id: 'c', prompt: 'saw {{steps.a.output}}' })]))
    await go(r, host(provider).h, { seed: [done('a')] })
    expect(stepRun(r, 'c')?.output).toBe('saw old-a')
  })

  it('reuses a finished loop whole, and goes on with an unfinished loop at its first unfinished round (ADR-0113)', async () => {
    const mk = () =>
      factory([
        step({ id: 'l', prompt: '', kind: 'loop', maxIterations: 3, stopWhen: 'never', steps: [step({ id: 'x', prompt: 'x{{iteration}}' })] }),
        step({ id: 'z', prompt: 'z {{previous}}' })
      ])
    const loopDone: StepRun[] = [
      done('l', { kind: 'loop', output: 'old-l#3/x' }),
      done('l#1/x', { iteration: 1 }), done('l#2/x', { iteration: 2 }), done('l#3/x', { iteration: 3 })
    ]
    const p1 = scripted((q) => q.prompt)
    const reused = run(mk())
    await go(reused, host(p1).h, { seed: loopDone })
    expect(p1.requests.map((q) => q.prompt)).toEqual(['z old-l#3/x'])
    expect(reused.stepRuns.map((s) => s.path)).toEqual(['l', 'l#1/x', 'l#2/x', 'l#3/x', 'z'])

    const p2 = scripted((q) => q.prompt)
    const restarted = run(mk())
    await go(restarted, host(p2).h, { seed: [done('l', { kind: 'loop', status: 'failed' }), done('l#1/x', { iteration: 1 })] })
    // Round 1 is copied, and the loop has its three rounds again from round 2.
    expect(p2.requests.map((q) => q.prompt)).toEqual(['x2', 'x3', 'x4', 'z x4'])
    expect(stepRun(restarted, 'l#1/x')?.output).toBe('old-l#1/x')
  })

  it('reuses a finished parallel group with its children', async () => {
    const provider = scripted((q) => q.prompt)
    const f = factory([step({ id: 'g', prompt: '', kind: 'parallel', steps: [step({ id: 'x', prompt: 'x' }), step({ id: 'y', prompt: 'y' })] }), step({ id: 'z', prompt: 'z {{previous}}|{{steps.x.output}}' })])
    const r = run(f)
    await go(r, host(provider).h, { seed: [done('g', { kind: 'parallel', output: '### x\nold-g/x' }), done('g/x'), done('g/y')] })
    expect(provider.requests.map((q) => q.prompt)).toEqual(['z ### x\nold-g/x|old-g/x'])
  })

  it('does not reuse steps after the first one that has no seed', async () => {
    const provider = scripted((q) => q.prompt)
    const r = run(factory([step({ id: 'a', prompt: 'a' }), step({ id: 'b', prompt: 'b' }), step({ id: 'c', prompt: 'c' })]))
    await go(r, host(provider).h, { seed: [done('a'), done('c')] }) // b missing: c must be recomputed
    expect(provider.requests.map((q) => q.prompt)).toEqual(['b', 'c'])
  })

  it('keeps skipped steps skipped', async () => {
    const provider = scripted((q) => q.prompt)
    const r = run(factory([step({ id: 'a', prompt: 'a' }), step({ id: 'b', prompt: 'b', disabled: true }), step({ id: 'c', prompt: 'c {{previous}}' })]))
    await go(r, host(provider).h, { seed: [done('a'), done('b', { status: 'skipped', output: '' })] })
    expect(provider.requests.map((q) => q.prompt)).toEqual(['c old-a'])
  })
})

async function waitUntil(cond: () => boolean, ms = 2000): Promise<void> {
  const start = Date.now()
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error('waitUntil timed out')
    await new Promise((res) => setTimeout(res, 2))
  }
}

describe('long command output', () => {
  const withProject = { context: { projectPath: '/proj', include: [], exclude: [], maxBytes: 60_000, includeTree: true } }
  it('shows later prompts the failure-focused text and keeps the whole output on the step', async () => {
    const noisy = [...Array.from({ length: 3000 }, (_, i) => `ok test ${i} passed`), 'FAIL test_payment: expected 100 but received 90', ...Array.from({ length: 3000 }, (_, i) => `ok later ${i} passed`)].join('\n')
    const provider = scripted(() => 'fixed')
    const { h } = host(provider, { runCommand: async () => ({ exitCode: 1, output: noisy, timedOut: false }) })
    const r = run(factory([
      step({ id: 'test', prompt: '', kind: 'command', command: 'npm test', allowFailure: true }),
      step({ id: 'fix', prompt: 'Fix: {{steps.test.output}}' })
    ], { ...withProject, trustCommands: true }))
    await go(r, h)
    expect(r.status).toBe('succeeded')
    const seen = provider.requests[0]?.prompt ?? ''
    expect(seen).toContain('FAIL test_payment: expected 100 but received 90')
    expect(seen).toContain('exit code: 1')
    expect(seen.length).toBeLessThan(26_000)
    expect(stepRun(r, 'test')?.output.length).toBeGreaterThan(noisy.length) // the step still holds everything, plus the exit line
    expect(stepRun(r, 'test')?.output).toContain('ok test 0 passed')
  })

  it('leaves short command output exactly as it was', async () => {
    const provider = scripted(() => 'x')
    const { h } = host(provider, { runCommand: async () => ({ exitCode: 0, output: 'all good', timedOut: false }) })
    const r = run(factory([step({ id: 'test', prompt: '', kind: 'command', command: 'npm test' }), step({ id: 'next', prompt: '{{previous}}' })], { ...withProject, trustCommands: true }))
    await go(r, h)
    expect(provider.requests[0]?.prompt).toBe('all good\nexit code: 0')
  })
})

describe('code quality steps (ADR-0137)', () => {
  const quality = (extra: Partial<ReturnType<typeof step>> = {}) => step({ id: 'q', prompt: '', kind: 'quality', ...extra })
  const withProject = { context: { projectPath: '/proj', include: [], exclude: [], maxBytes: 60_000, includeTree: true } }

  it('asks first, scans the project folder and keeps the report as plain text, with the marker only when nothing is left', async () => {
    const inputs: string[] = []
    const asked: EngineEvent[] = []
    const answers = [{ text: 'Code quality: gate ERROR, 1 open issue(s).\nsrc/a.ts:3 MAJOR ts:S1: Do not {{input}}', clean: false }, { text: 'Code quality: gate OK, 0 open issue(s).', clean: true }]
    const { h } = host(scripted(() => 'x'), {
      quality: { analyse: async ({ projectPath }) => (inputs.push(projectPath), answers.shift() as { text: string; clean: boolean }) },
      emit: (e) => void asked.push(e),
      requestApproval: async () => ({ action: 'approve' })
    })
    const dirty = run(factory([quality()], withProject))
    await go(dirty, h)
    expect(asked.some((e) => e.type === 'approval.requested' && e.gate === 'before' && e.path === 'q')).toBe(true)
    expect(dirty.stepRuns[0]?.output).toContain('src/a.ts:3 MAJOR')
    expect(dirty.stepRuns[0]?.output).not.toContain('QUALITY_CLEAN')
    expect(inputs).toEqual(['/proj'])

    const clean = run(factory([quality()], { ...withProject, trustCommands: true }))
    await go(clean, h)
    expect(clean.stepRuns[0]?.output).toMatch(/gate OK[\s\S]*\nQUALITY_CLEAN$/)
  })

  it('fails with the reason when the server is not ready, and never starts anything itself', async () => {
    const { h } = host(scripted(() => 'x'), {
      quality: { analyse: async () => { throw new Error('The code quality server is not ready: Docker is not installed.') } }
    })
    const r = run(factory([quality()], { ...withProject, trustCommands: true }))
    await go(r, h)
    expect(r.status).toBe('failed')
    expect(r.stepRuns[0]?.error).toMatch(/not ready/)
  })

  it('fails before asking anything when the build has no server or the factory has no folder', async () => {
    const approvals: EngineEvent[] = []
    const none = host(scripted(() => 'x'), { emit: (e) => void approvals.push(e) })
    const r = run(factory([quality()], withProject))
    await go(r, none.h)
    expect(r.stepRuns[0]?.error).toBe('This build has no code quality server.')
    expect(approvals.some((e) => e.type === 'approval.requested')).toBe(false)
  })

  it('lets a loop stop on the marker: the scan runs again after the fix until it is clean', async () => {
    let scans = 0
    const { h } = host(scripted(() => 'fixed'), {
      quality: { analyse: async () => (++scans < 2 ? { text: 'Code quality: gate ERROR, 2 open issue(s).', clean: false } : { text: 'Code quality: gate OK, 0 open issue(s).', clean: true }) }
    })
    const loop = step({ id: 'loop', kind: 'loop', prompt: '', maxIterations: 4, stopWhen: 'QUALITY_CLEAN', steps: [quality(), step({ id: 'fix', prompt: 'Fix this:\n{{previous}}' })] })
    const r = run(factory([loop], { ...withProject, trustCommands: true }))
    await go(r, h)
    expect(r.status).toBe('succeeded')
    expect(scans).toBe(2)
  })
})
