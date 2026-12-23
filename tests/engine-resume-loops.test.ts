import { describe, expect, it } from 'vitest'
import type { Run, Step, StepRun } from '../src/shared/domain'
import { executeRun, type EngineHost } from '../src/core/engine/engine'
import { RunManager, type RunManagerDeps } from '../src/core/engine/run-manager'
import { RunStore } from '../src/core/store/stores'
import { describeResumePoint, finishedRounds, resumePoint } from '../src/shared/resume-helpers'
import { VERIFICATION_ERROR_PREFIX } from '../src/shared/autopilot-helpers'
import { factory, host, run, scripted, step } from './engine-helpers'
import { tempDir } from './helpers'

const go = (r: Run, h: EngineHost, extra: Partial<Parameters<typeof executeRun>[0]> = {}) =>
  executeRun({ run: r, host: h, signal: new AbortController().signal, retryDelayMs: 1, ...extra })
const stepRun = (r: Run, path: string) => r.stepRuns.find((s) => s.path === path)

const verdict = (category: string, v: 'pass' | 'fail') => `\`\`\`verification\n${JSON.stringify({ category, verdict: v, findings: v === 'fail' ? ['fix it'] : [] })}\n\`\`\``
const suite = (id: string, verifies: Step['verifies'], prompt = `review ${id}`): Step => ({ ...step({ id, prompt }), verifies })
const verifyLoop = (body: Step[], max: number, extra: Partial<Step> = {}): Step => ({ ...step({ id: 'verify', prompt: '' }), kind: 'loop', maxIterations: max, stopWhenVerified: true, steps: body, ...extra })

/** The run a resume starts from: what the earlier run left behind, as the manager hands it to the engine. */
const resumeOf = (earlier: Run): { seed: StepRun[]; verification: Run['verification'] } => ({ seed: earlier.stepRuns, verification: earlier.verification })

describe('resuming inside a verified loop (ADR-0113)', () => {
  it('goes on at the round after the last finished one, with its full number of rounds again', async () => {
    // The project checks fail in rounds 1 to 3 and pass in the 4th.
    const provider = scripted((req) => (req.prompt.includes('review base') ? verdict('baseline', provider.requests.filter((q) => q.prompt.includes('review base')).length >= 4 ? 'pass' : 'fail') : 'x'))
    const f = factory([verifyLoop([suite('base', 'baseline', 'review base last:{{steps.base.output}}')], 2)])
    const first = run(f, 'task')
    await go(first, host(provider).h)
    expect(first.status).toBe('failed')
    expect(first.error).toBe(`${VERIFICATION_ERROR_PREFIX}: Project checks still failing after 2 rounds.`)
    expect(provider.requests).toHaveLength(2)

    const second = run(f, 'task')
    second.verification = first.verification
    await go(second, host(provider).h, { seed: first.stepRuns })
    // Rounds 1 and 2 were copied, not asked again: only rounds 3 and 4 called the model.
    expect(provider.requests).toHaveLength(4)
    expect(second.status).toBe('succeeded')
    expect(second.stepRuns.map((s) => s.path).filter((p) => p.endsWith('/base'))).toEqual(['verify#1/base', 'verify#2/base', 'verify#3/base', 'verify#4/base'])
    expect(stepRun(second, 'verify')?.loopEnd).toMatchObject({ reason: 'verified', iterations: 4 })
    // Round 3 saw what round 2 found.
    expect(provider.requests[2]?.prompt).toContain('fix it')
    expect(stepRun(second, 'verify#1/base')?.output).toBe(stepRun(first, 'verify#1/base')?.output)
  })

  it('can be resumed again and again, and each resume counts its rounds from where it started', async () => {
    const provider = scripted(() => verdict('baseline', 'fail'))
    const f = factory([verifyLoop([suite('base', 'baseline')], 1)])
    let last = run(f, 'task')
    await go(last, host(provider).h)
    expect(last.error).toContain('after 1 round.')
    for (const total of [2, 3, 4]) {
      const next = run(f, 'task')
      next.verification = last.verification
      await go(next, host(provider).h, { seed: last.stepRuns })
      expect(next.status).toBe('failed')
      expect(next.error).toContain(`after ${total} rounds.`)
      last = next
    }
    expect(provider.requests).toHaveLength(4)
    expect(last.stepRuns.filter((s) => s.path.endsWith('/base')).map((s) => s.path)).toEqual(['verify#1/base', 'verify#2/base', 'verify#3/base', 'verify#4/base'])
  })

  it('asks for the strong tier from the round the loop escalates at, counted over the whole run', async () => {
    const provider = scripted(() => verdict('baseline', 'fail'))
    const f = factory([verifyLoop([suite('base', 'baseline')], 2, { escalateAfter: 2 })])
    const first = run(f, 'task')
    await go(first, host(provider).h)
    const second = run(f, 'task')
    second.verification = first.verification
    const { h } = host(provider)
    const escalated: Array<boolean | undefined> = []
    await go(second, { ...h, resolveProvider: async (sel, fac) => (escalated.push(sel.escalate), h.resolveProvider(sel, fac)) }, { seed: first.stepRuns })
    expect(escalated).toEqual([true, true]) // rounds 3 and 4: both come after the second
  })

  it('copies the steps of a half-done round and runs from the one that stopped', async () => {
    const f = factory([
      step({
        id: 'l', prompt: '', kind: 'loop', maxIterations: 2, stopWhen: 'never',
        steps: [step({ id: 'a', prompt: 'a{{iteration}}' }), step({ id: 'b', prompt: 'b{{iteration}} after {{steps.a.output}}' })]
      })
    ])
    const broken = scripted((q) => (q.prompt.startsWith('b2') ? new Error('boom') : q.prompt))
    const first = run(f, 'task')
    await go(first, host(broken).h)
    expect(first.status).toBe('failed')
    expect(stepRun(first, 'l#2/a')?.status).toBe('succeeded')
    expect(stepRun(first, 'l#2/b')?.status).toBe('failed')

    const provider = scripted((q) => q.prompt)
    const second = run(f, 'task')
    await go(second, host(provider).h, { seed: first.stepRuns })
    // a2 is copied; b2 runs; then two rounds in all counted from round 2 (2 and 3).
    expect(provider.requests.map((q) => q.prompt)).toEqual(['b2 after a2', 'a3', 'b3 after a3'])
    expect(second.status).toBe('succeeded')
    expect(stepRun(second, 'l#2/a')?.output).toBe('a2')
    expect(stepRun(second, 'l')?.loopEnd).toMatchObject({ reason: 'limit', iterations: 3 })
  })

  it('carries the earlier run\'s checks to the resumed run, so a copied classifier is not missed', async () => {
    const provider = scripted((req) => (req.prompt.includes('classify') ? '```verification-plan\n["ui"]\n```' : req.prompt.includes('review ui') ? verdict('ui', 'fail') : verdict('baseline', 'pass')))
    const f = factory([{ ...step({ id: 'cls', prompt: 'classify' }), classifies: true }, verifyLoop([suite('base', 'baseline'), suite('ui', 'ui')], 1)])
    const first = run(f, 'tidy')
    await go(first, host(provider).h)
    expect(first.verification?.categories).toEqual(['baseline', 'ui'])
    expect(first.status).toBe('failed')

    const second = run(f, 'tidy')
    second.verification = first.verification
    await go(second, host(provider).h, { seed: first.stepRuns })
    expect(stepRun(second, 'verify#2/ui')?.status).toBe('succeeded') // not skipped as "not chosen"
    expect(second.error).toContain('UI review')
    expect(provider.requests.filter((q) => q.prompt.includes('classify'))).toHaveLength(1)
  })

  it('does not copy a round the earlier run only half did when a step of it is missing', () => {
    const body = [step({ id: 'a', prompt: 'a' }), step({ id: 'b', prompt: 'b' })]
    const done = (path: string, status: StepRun['status'] = 'succeeded'): StepRun => ({ path, stepId: path.split('/').pop() as string, title: path, kind: 'custom', status, output: '' })
    expect(finishedRounds(body, 'l', [])).toBe(0)
    expect(finishedRounds(body, 'l', [done('l#1/a'), done('l#1/b', 'skipped'), done('l#2/a')])).toBe(1)
    expect(finishedRounds(body, 'l', [done('l#1/a'), done('l#1/b'), done('l#2/a'), done('l#2/b'), done('l#3/a'), done('l#3/b', 'failed')])).toBe(2)
    expect(finishedRounds(body, 'l', [done('l#1/a'), done('l#1/b', 'cancelled')])).toBe(0)
    expect(finishedRounds([], 'l', [done('l#1/a')])).toBe(0)
    // Round 10 is not read as round 1.
    expect(finishedRounds(body, 'l', [done('l#10/a'), done('l#10/b')])).toBe(0)
  })
})

describe('resuming inside a parallel group (ADR-0113)', () => {
  it('runs only the children that did not finish, and the rest of the run goes on from their outputs', async () => {
    let yCalls = 0
    const provider = scripted(async (q) => {
      if (q.prompt === 'y') {
        await new Promise((r) => setTimeout(r, 40)) // x is done by now
        return ++yCalls === 1 ? new Error('boom') : 'y-out'
      }
      return q.prompt === 'x' ? 'x-out' : q.prompt
    })
    const f = factory([
      step({ id: 'g', prompt: '', kind: 'parallel', steps: [step({ id: 'x', prompt: 'x' }), step({ id: 'y', prompt: 'y' })] }),
      step({ id: 'z', prompt: 'z {{steps.x.output}} {{steps.y.output}}' })
    ])
    const first = run(f, 'task')
    await go(first, host(provider).h)
    expect(first.status).toBe('failed')
    expect(stepRun(first, 'g/x')?.status).toBe('succeeded')
    expect(stepRun(first, 'g/y')?.status).toBe('failed')

    const before = provider.requests.length
    const second = run(f, 'task')
    await go(second, host(provider).h, { seed: first.stepRuns })
    expect(second.status).toBe('succeeded')
    expect(provider.requests.slice(before).map((q) => q.prompt)).toEqual(['y', 'z x-out y-out'])
    expect(stepRun(second, 'g')?.output).toBe('### x\nx-out\n\n### y\ny-out')
  })
})

describe('where a resume goes on (the button)', () => {
  const done = (path: string, status: StepRun['status'] = 'succeeded'): StepRun => ({ path, stepId: path.split('/').pop() as string, title: path, kind: 'custom', status, output: '' })
  const steps = [step({ id: 'implement', prompt: 'i' }), verifyLoop([suite('base', 'baseline'), suite('acceptance', 'acceptance')], 4)]

  it('names the step that failed, and for a loop the round and the last round it may reach', () => {
    expect(resumePoint(steps, [])).toMatchObject({ stepId: 'implement' })
    expect(resumePoint(steps, [done('implement')])).toMatchObject({ stepId: 'verify', round: 1, lastRound: 4 })
    const four = ['base', 'acceptance'].flatMap((id) => [1, 2, 3, 4].map((n) => done(`verify#${n}/${id}`)))
    const point = resumePoint(steps, [done('implement'), done('verify', 'failed'), ...four])
    expect(point).toMatchObject({ stepId: 'verify', title: 'verify', round: 5, lastRound: 8 })
    expect(describeResumePoint(point)).toBe('Continue from verify, round 5')
    expect(describeResumePoint(resumePoint(steps, []))).toBe('Continue from implement')
    expect(resumePoint(steps, [done('implement'), done('verify')])).toBeUndefined()
  })

  it('uses three rounds when the loop sets none', () => {
    const loop = { ...verifyLoop([suite('base', 'baseline')], 3), maxIterations: undefined }
    expect(resumePoint([loop], [])).toMatchObject({ round: 1, lastRound: 3 })
  })
})

describe('RunManager.resume keeps what the run was (ADR-0113)', () => {
  async function manager(provider: ReturnType<typeof scripted>, f: ReturnType<typeof factory>) {
    const runs = new RunStore(await tempDir('aif-resume-loop-'))
    const deps: RunManagerDeps = {
      runs,
      getFactory: async () => f,
      resolveProvider: async (sel) => ({ provider, providerId: 'fake', providerName: 'Fake', model: sel.model }),
      buildFiles: async () => '',
      buildMemory: async () => '',
      buildDiff: async () => '',
      buildItem: async () => '',
      resolveOrigin: async () => {
        throw new Error('not used')
      },
      runCommand: async () => ({ exitCode: 0, output: '', timedOut: false }),
      remember: async () => 'mem',
      maxRunsKept: async () => 0,
      publish: () => undefined
    }
    return { manager: new RunManager(deps), runs }
  }

  it('hands a message on until a step that succeeded has read it, then never again (ADR-0129)', async () => {
    // `pick` fails first, then `build` fails with the message in hand, then `build` succeeds and `check` fails.
    const script: Record<string, (string | Error)[]> = { pick: [new Error('down'), 'picked'], build: [new Error('down'), 'built'], check: [new Error('down'), 'fine'] }
    const provider = scripted((req) => script[req.prompt]?.shift() ?? 'x')
    const f = factory([{ ...step({ id: 'pick', prompt: 'pick', kind: 'plan' }), classifies: true }, step({ id: 'build', prompt: 'build', kind: 'generate' }), step({ id: 'check', prompt: 'check' })])
    const { manager: m, runs } = await manager(provider, f)
    let { runId } = await m.start({ factoryId: f.id, input: 'task' }, 'autopilot', { steer: ['Use the {{x}} client.', ' '] })
    await m.wait(runId)
    for (let i = 0; i < 3; i++) {
      runId = (await m.resume(runId)).runId
      await m.wait(runId)
    }
    expect((await runs.get(runId))?.status).toBe('succeeded')
    const told = provider.requests.map((r) => [r.prompt, (r.system ?? '').includes('Use the { {x} } client.')])
    expect(told).toEqual([['pick', false], ['pick', false], ['build', true], ['build', true], ['check', false], ['check', false]])
  })

  it('hands the checks the first run chose to the resumed run, and goes on inside the loop', async () => {
    const provider = scripted((req) => (req.prompt.includes('classify') ? '```verification-plan\n["ui"]\n```' : req.prompt.includes('review ui') ? verdict('ui', provider.requests.length > 4 ? 'pass' : 'fail') : verdict('baseline', 'pass')))
    const f = factory([{ ...step({ id: 'cls', prompt: 'classify' }), classifies: true }, verifyLoop([suite('base', 'baseline'), suite('ui', 'ui')], 1)])
    const { manager: m, runs } = await manager(provider, f)
    const { runId } = await m.start({ factoryId: f.id, input: 'tidy' })
    await m.wait(runId)
    const failed = await runs.get(runId)
    expect(failed?.status).toBe('failed')

    const resumed = await m.resume(runId)
    await m.wait(resumed.runId)
    const second = await runs.get(resumed.runId)
    expect(second).toMatchObject({ status: 'succeeded', trigger: 'resume', resumedFrom: runId })
    expect(second?.verification?.categories).toEqual(['baseline', 'ui'])
    expect(second?.stepRuns.map((s) => s.path)).toEqual(expect.arrayContaining(['verify#1/ui', 'verify#2/ui']))
  })

  it('keeps an autopilot run an autopilot run, which is attended nowhere and reported to its edition', async () => {
    const provider = scripted(() => verdict('baseline', 'fail'))
    const f = factory([verifyLoop([suite('base', 'baseline')], 1)])
    const { manager: m, runs } = await manager(provider, f)
    const { runId } = await m.start({ factoryId: f.id, input: 'task' }, 'autopilot')
    await m.wait(runId)
    const resumed = await m.resume(runId)
    await m.wait(resumed.runId)
    expect((await runs.get(resumed.runId))?.trigger).toBe('autopilot')
  })
})

describe('a verified loop remembers what passed and stops when it goes nowhere (ADR-0116)', () => {
  it('does not run a category again once it passed, until one last round that looks at every remembered one when the host cannot compare', async () => {
    let securityCalls = 0
    const provider = scripted((q) => (q.prompt.includes('review ui') ? verdict('ui', 'pass') : verdict('security', ++securityCalls >= 2 ? 'pass' : 'fail')))
    const f = factory([verifyLoop([suite('ui', 'ui'), suite('sec', 'security')], 2)])
    const r = run(f, 'task')
    r.verification = { categories: ['ui', 'security'], sources: {} }
    const done = await go(r, host(provider).h)
    expect(done.status).toBe('succeeded')
    // Round 2 skips the interface review that passed in round 1; round 3 (one more than the limit of 2) runs everything again.
    const ui = done.stepRuns.filter((s) => s.path.endsWith('/ui'))
    expect(ui.map((s) => [s.path, s.status])).toEqual([['verify#1/ui', 'succeeded'], ['verify#2/ui', 'skipped'], ['verify#3/ui', 'succeeded']])
    expect(ui[1]?.skipReason).toMatch(/^Passed in round 1/)
    // The security review ran in round 2 on what round 3 sees (round 3 fixes nothing), so it is not asked again (ADR-0155).
    expect(done.stepRuns.filter((s) => s.path.endsWith('/sec')).map((s) => s.status)).toEqual(['succeeded', 'succeeded', 'skipped'])
    expect(provider.requests).toHaveLength(4)
  })

  it('runs a remembered category again in the last round, and it can fail there', async () => {
    let uiCalls = 0
    const provider = scripted((q) => (q.prompt.includes('review ui') ? verdict('ui', ++uiCalls === 1 ? 'pass' : 'fail') : verdict('security', provider.requests.filter((x) => x.prompt.includes('review sec')).length >= 2 ? 'pass' : 'fail')))
    const f = factory([verifyLoop([suite('ui', 'ui'), suite('sec', 'security')], 3)])
    const r = run(f, 'task')
    r.verification = { categories: ['ui', 'security'], sources: {} }
    const done = await go(r, host(provider).h)
    // Round 1: ui passes, security fails. Round 2: ui is remembered, security passes. Round 3 confirms: ui fails now, so the loop goes on.
    expect(stepRun(done, 'verify#2/ui')?.status).toBe('skipped')
    expect(stepRun(done, 'verify#3/ui')?.status).toBe('succeeded')
    expect(done.status).toBe('failed')
    expect(done.error).toContain('UI review still failing')
  })

  /** security fails in round 1 and passes after; ui passes in round 1 and then answers `later`, one per call. */
  const lateFinding = async (max: number, later: ('pass' | 'fail')[]) => {
    let uiCalls = 0
    let securityCalls = 0
    const provider = scripted((q) => (q.prompt.includes('review ui') ? verdict('ui', ++uiCalls === 1 ? 'pass' : (later[Math.min(uiCalls - 2, later.length - 1)] as 'pass' | 'fail')) : verdict('security', ++securityCalls >= 2 ? 'pass' : 'fail')))
    const r = run(factory([verifyLoop([suite('ui', 'ui'), suite('sec', 'security')], max)]), 'task')
    r.verification = { categories: ['ui', 'security'], sources: {} }
    return go(r, host(provider).h)
  }

  it('gives one more round to fix what the confirming round found at the limit, and confirms it (ADR-0175)', async () => {
    const done = await lateFinding(3, ['fail', 'pass'])
    expect(done.status).toBe('succeeded')
    // Round 3 confirms and finds something, round 4 fixes it, round 5 confirms.
    expect(stepRun(done, 'verify')?.loopEnd).toMatchObject({ reason: 'verified', iterations: 5 })
  })

  it('gives that round also when the confirming round was itself the one allowed past the limit', async () => {
    const done = await lateFinding(2, ['fail', 'pass'])
    expect(done.status).toBe('succeeded')
    expect(stepRun(done, 'verify')?.loopEnd).toMatchObject({ reason: 'verified', iterations: 5 })
  })

  it('stops when the late fix round does not fix it', async () => {
    const done = await lateFinding(3, ['fail'])
    expect(done.status).toBe('failed')
    expect(done.error).toContain('UI review still failing after 4 rounds')
    expect(done.stepRuns.some((s) => s.path.startsWith('verify#5/'))).toBe(false)
  })

  it('gives the late fix round only once', async () => {
    // Fails on confirming, passes the fix round, fails on the confirming round again.
    let securityCalls = 0
    const provider = scripted((q) => {
      if (!q.prompt.includes('review sec')) {
        const n = provider.requests.filter((x) => x.prompt.includes('review ui')).length
        return verdict('ui', n === 2 ? 'fail' : 'pass')
      }
      return verdict('security', [1, 3].includes(++securityCalls) ? 'fail' : 'pass')
    })
    const r = run(factory([verifyLoop([suite('ui', 'ui'), suite('sec', 'security')], 3)]), 'task')
    r.verification = { categories: ['ui', 'security'], sources: {} }
    const done = await go(r, host(provider).h)
    expect(done.status).toBe('failed')
    expect(done.error).toContain('Security review still failing after 5 rounds')
  })

  it('gives a resumed run its own late fix round', async () => {
    let uiCalls = 0
    let securityCalls = 0
    // The first run fails both reviews twice. The resumed one confirms at its limit, finds something, and fixes it.
    const provider = scripted((q) => (q.prompt.includes('review ui') ? verdict('ui', [1, 2, 4].includes(++uiCalls) ? 'fail' : 'pass') : verdict('security', ++securityCalls <= 3 ? 'fail' : 'pass')))
    const f = factory([verifyLoop([suite('ui', 'ui'), suite('sec', 'security')], 2)])
    const first = run(f, 'task')
    first.verification = { categories: ['ui', 'security'], sources: {} }
    await go(first, host(provider).h)
    expect(first.status).toBe('failed')

    const second = run(f, 'task')
    second.verification = first.verification
    await go(second, host(provider).h, { seed: first.stepRuns })
    expect(second.status).toBe('succeeded')
    expect(stepRun(second, 'verify')?.loopEnd).toMatchObject({ reason: 'verified', iterations: 7 })
  })

  it('says a remembered check runs again only if a fix touches what it checks', async () => {
    let securityCalls = 0
    const provider = scripted((q) => (q.prompt.includes('review ui') ? verdict('ui', 'pass') : verdict('security', ++securityCalls >= 2 ? 'pass' : 'fail')))
    const r = run(factory([verifyLoop([suite('ui', 'ui'), suite('sec', 'security')], 2)]), 'task')
    r.verification = { categories: ['ui', 'security'], sources: {} }
    const done = await go(r, host(provider).h)
    expect(stepRun(done, 'verify#2/ui')?.skipReason).toBe('Passed in round 1; it runs again in the last round if a fix touches what it checks.')
  })

  it('stops when the same check fails three rounds in a row without the count going down', async () => {
    const provider = scripted(() => verdict('security', 'fail'))
    const f = factory([verifyLoop([suite('sec', 'security')], 6)])
    const r = run(f, 'task')
    r.verification = { categories: ['security'], sources: {} }
    const done = await go(r, host(provider).h)
    expect(done.status).toBe('failed')
    expect(provider.requests).toHaveLength(3)
    expect(done.error).toContain(VERIFICATION_ERROR_PREFIX)
    expect(done.error).toContain('did not go down')
    expect(done.error).toContain('stopped after 3 rounds')
  })
})

describe('the last round reruns only what a fix touched since it passed (ADR-0155)', () => {
  /** ui passes in round 1 and is remembered; security fails in round 1 and passes in round 2 after a fix to `file`. */
  const scenario = (categories: Step['verifies'][] = ['ui', 'security']) => {
    let securityCalls = 0
    const provider = scripted((q) => (q.prompt.includes('review acc') ? verdict('acceptance', 'pass') : q.prompt.includes('review ui') ? verdict('ui', 'pass') : verdict('security', ++securityCalls >= 2 ? 'pass' : 'fail')))
    const suites = [suite('ui', 'ui'), suite('sec', 'security'), suite('acc', 'acceptance')].filter((s) => categories.includes(s.verifies))
    const r = run(factory([verifyLoop(suites, 2)]), 'task')
    r.verification = { categories: categories as NonNullable<Run['verification']>['categories'], sources: {} }
    return { provider, r }
  }
  const stampsBy = (...rounds: Record<string, string | null>[]): EngineHost['changeStamps'] => {
    let calls = 0
    return async () => rounds[Math.min(calls++, rounds.length - 1)] as Record<string, string | null>
  }

  it('ends without another round when no fix touched what a remembered check looks at', async () => {
    const { provider, r } = scenario()
    const done = await go(r, host(provider, { changeStamps: stampsBy({ 'src/auth/token.ts': 'a' }, { 'src/auth/token.ts': 'b' }) }).h)
    expect(done.status).toBe('succeeded')
    expect(stepRun(done, 'verify#3/ui')).toBeUndefined()
    expect(stepRun(done, 'verify')?.loopEnd).toMatchObject({ reason: 'verified', iterations: 2 })
    expect(provider.requests).toHaveLength(3)
  })

  it('runs a remembered check again when a fix touched its concern, a file that came or went included', async () => {
    const { provider, r } = scenario()
    const done = await go(r, host(provider, { changeStamps: stampsBy({ 'src/a.ts': 'a' }, { 'src/a.ts': 'a', 'src/renderer/App.tsx': 'b' }) }).h)
    expect(done.status).toBe('succeeded')
    expect(stepRun(done, 'verify#3/ui')?.status).toBe('succeeded')
    // security ran and passed in round 2 and nothing changed since: it is not asked again.
    expect(stepRun(done, 'verify#3/sec')?.status).toBe('skipped')
    expect(provider.requests).toHaveLength(4)
  })

  it('always looks at the task coverage again, even when nothing it covers changed', async () => {
    const { provider, r } = scenario(['acceptance', 'security'])
    const done = await go(r, host(provider, { changeStamps: stampsBy({}) }).h)
    expect(done.status).toBe('succeeded')
    expect(stepRun(done, 'verify#2/acc')?.status).toBe('skipped')
    expect(stepRun(done, 'verify#3/acc')?.status).toBe('succeeded')
  })

  it('does not ask the task coverage again about the files it passed on in the round before (ADR-0176)', async () => {
    let accCalls = 0
    const provider = scripted((q) => (q.prompt.includes('review acc') ? verdict('acceptance', ++accCalls >= 2 ? 'pass' : 'fail') : verdict(q.prompt.includes('review ui') ? 'ui' : 'security', 'pass')))
    const r = run(factory([verifyLoop([suite('ui', 'ui'), suite('sec', 'security'), suite('acc', 'acceptance')], 2)]), 'task')
    r.verification = { categories: ['acceptance', 'security', 'ui'], sources: {} }
    const before = { 'src/a.ts': 'a' }
    const after = { 'src/a.ts': 'a', 'src/renderer/App.tsx': 'b' }
    // Taken twice a round: just before the coverage runs, and at the end.
    const done = await go(r, host(provider, { changeStamps: stampsBy(before, before, after, after) }).h)
    expect(done.status).toBe('succeeded')
    expect([stepRun(done, 'verify#2/acc')?.status, stepRun(done, 'verify#3/acc')?.status]).toEqual(['succeeded', 'skipped'])
    expect(accCalls).toBe(2)
    expect(stepRun(done, 'verify#3/ui')?.status).toBe('succeeded')
    expect(stepRun(done, 'verify#3/sec')?.status).toBe('skipped')
  })

  it('asks the task coverage again when the files changed while it ran, or when they cannot be proven the same', async () => {
    const base = { 'src/a.ts': 'a' }
    const ui = { 'src/a.ts': 'a', 'src/renderer/App.tsx': 'b' }
    const unread = { ...ui, 'src/big.ts': null }
    const cases: EngineHost['changeStamps'][] = [stampsBy(base, base, ui, { ...ui, 'src/b.ts': 'c' }), stampsBy(base, base, unread, unread), async () => { throw new Error('no git') }]
    for (const changeStamps of cases) {
      let accCalls = 0
      const provider = scripted((q) => (q.prompt.includes('review acc') ? verdict('acceptance', ++accCalls >= 2 ? 'pass' : 'fail') : verdict(q.prompt.includes('review ui') ? 'ui' : 'security', 'pass')))
      const r = run(factory([verifyLoop([suite('ui', 'ui'), suite('sec', 'security'), suite('acc', 'acceptance')], 2)]), 'task')
      r.verification = { categories: ['acceptance', 'security', 'ui'], sources: {} }
      const done = await go(r, host(provider, { changeStamps }).h)
      expect(done.status).toBe('succeeded')
      expect(stepRun(done, 'verify#3/acc')?.status).toBe('succeeded')
    }
  })

  it('counts a file it could not read as changed', async () => {
    const { provider, r } = scenario()
    const done = await go(r, host(provider, { changeStamps: stampsBy({ 'src/renderer/App.tsx': null }) }).h)
    expect(stepRun(done, 'verify#3/ui')?.status).toBe('succeeded')
  })

  it('runs every remembered check again when the stamps cannot be taken', async () => {
    const { provider, r } = scenario()
    const done = await go(r, host(provider, { changeStamps: async () => { throw new Error('no git') } }).h)
    expect(done.status).toBe('succeeded')
    expect(stepRun(done, 'verify#3/ui')?.status).toBe('succeeded')
  })

  it('takes the stamps through the run manager', async () => {
    let securityCalls = 0
    const provider = scripted((q) => (q.prompt.includes('review base') ? verdict('baseline', 'pass') : q.prompt.includes('review ui') ? verdict('ui', 'pass') : verdict('security', ++securityCalls >= 2 ? 'pass' : 'fail')))
    const f = factory([verifyLoop([suite('base', 'baseline'), suite('ui', 'ui'), suite('sec', 'security')], 2)])
    const runs = new RunStore(await tempDir('aif-stamps-'))
    let stamped = 0
    const m = new RunManager({
      runs,
      getFactory: async () => f,
      resolveProvider: async (sel) => ({ provider, providerId: 'fake', providerName: 'Fake', model: sel.model }),
      buildFiles: async () => '',
      buildMemory: async () => '',
      buildDiff: async () => '',
      buildItem: async () => '',
      changedPaths: async () => ['src/renderer/App.tsx', 'src/main/auth.ts'],
      changeStamps: async () => (++stamped, { 'docs/notes.md': String(stamped) }),
      resolveOrigin: async () => {
        throw new Error('not used')
      },
      runCommand: async () => ({ exitCode: 0, output: '', timedOut: false }),
      remember: async () => 'mem',
      maxRunsKept: async () => 0,
      publish: () => undefined
    })
    const { runId } = await m.start({ factoryId: f.id, input: 'task' })
    await m.wait(runId)
    const done = await runs.get(runId)
    expect(done?.error).toBeUndefined()
    expect(done?.status).toBe('succeeded')
    expect(done?.verification?.categories).toEqual(['baseline', 'security', 'ui'])
    expect(stamped).toBe(2)
    // Only documentation changed between the rounds: the remembered interface review is not asked again.
    expect(done?.stepRuns.some((s) => s.path === 'verify#3/ui')).toBe(false)
  })
})
