import { describe, expect, it } from 'vitest'
import type { ApprovalDecision } from '../src/shared/api'
import type { Run, StepRun } from '../src/shared/domain'
import { executeRun, type EngineEvent, type EngineHost } from '../src/core/engine/engine'
import { AppError } from '../src/core/errors'
import { createRun } from '../src/core/engine/engine'
import { supervisedPolicy } from '../src/shared/autonomy-helpers'
import { factory, host, scripted, step } from './engine-helpers'

const go = (r: Run, h: EngineHost, signal = new AbortController().signal) => executeRun({ run: r, host: h, signal, retryDelayMs: 1 })
const stepRun = (r: Run, path: string): StepRun | undefined => r.stepRuns.find((s) => s.path === path)
const judgedWhen = (question = 'Is it blocked?', extra: object = {}) => ({ source: 'previous', op: 'judged' as const, value: '', question, ...extra })

type Judge = NonNullable<EngineHost['judge']>
const answering = (p: number | Error | ((question: string, text: string, n: number) => number | Error)): { judge: Judge; asked: { question: string; text: string }[] } => {
  const asked: { question: string; text: string }[] = []
  return {
    asked,
    judge: {
      async noul({ question, text }) {
        asked.push({ question, text })
        const out = typeof p === 'function' ? p(question, text, asked.length) : p
        if (out instanceof Error) throw out
        return out
      }
    }
  }
}

/** Answers every gate the way `decide` says, remembering what each gate looked like. */
const person = (decide: (gate: string, step: StepRun | undefined) => ApprovalDecision, r?: () => Run) => {
  const gates: { path: string; gate: string; text?: string }[] = []
  const requestApproval: EngineHost['requestApproval'] = async (path, gate) => {
    const sr = r?.().stepRuns.find((s) => s.path === path)
    gates.push({ path, gate, text: sr?.pendingCommand?.text })
    return decide(gate, sr)
  }
  return { gates, requestApproval }
}

const judgedEvents = (events: EngineEvent[]) => events.filter((e): e is Extract<EngineEvent, { type: 'condition.judged' }> => e.type === 'condition.judged')

describe('judged conditions on a step', () => {
  const steps = () => [step({ id: 'review', prompt: 'review' }), step({ id: 'fix', prompt: 'fix {{previous}}', when: judgedWhen('Did the review find a blocking problem?') })]

  it('runs the step when the AI says yes, and sends the question and the one output it is about', async () => {
    const provider = scripted((q) => (q.prompt === 'review' ? 'Found a SQL injection.' : 'fixed'))
    const j = answering(0.93)
    const { h, events } = host(provider, { judge: j.judge })
    const r = createRun(factory(steps()), 'task')
    await go(r, h)
    expect(r.status).toBe('succeeded')
    expect(stepRun(r, 'fix')?.status).toBe('succeeded')
    expect(j.asked).toEqual([{ question: 'Did the review find a blocking problem?', text: 'Found a SQL injection.' }])
    expect(judgedEvents(events)).toEqual([{ type: 'condition.judged', path: 'fix', question: 'Did the review find a blocking problem?', outcome: 'yes', probability: 0.93 }])
  })

  it('asks the same question about the same text once per run, and every time about a different text or after a failure', async () => {
    const provider = scripted(() => 'Same answer every time.')
    const j = answering(0.9)
    const { h, events } = host(provider, { judge: j.judge })
    const two = [step({ id: 'a', prompt: 'a' }), step({ id: 'b', prompt: 'b', when: judgedWhen('Q?') }), step({ id: 'c', prompt: 'c', when: judgedWhen('Q?') }), step({ id: 'd', prompt: 'd', when: judgedWhen('Other?') })]
    const r = createRun(factory(two), 'task')
    await go(r, h)
    // b and c ask the identical question about the identical previous text: one request. d asks something else.
    expect(j.asked.map((x) => x.question)).toEqual(['Q?', 'Other?'])
    expect(judgedEvents(events).map((e) => e.path)).toEqual(['b', 'c', 'd']) // the audit trail still shows every judgement

    const flaky = answering((_q, _t, n) => (n === 1 ? new AppError('down', 'network') : 0.9))
    const second = host(scripted(() => 'x'), { judge: flaky.judge })
    const r2 = createRun(factory([step({ id: 'a', prompt: 'a' }), step({ id: 'b', prompt: 'b', when: judgedWhen('Q?') }), step({ id: 'c', prompt: 'c', when: judgedWhen('Q?') })]), 'task')
    await go(r2, second.h)
    expect(flaky.asked).toHaveLength(2) // a failure is not remembered
  })

  it('skips the step, without failing the run, when the AI says no', async () => {
    const provider = scripted(() => 'Looks fine.')
    const { h, events } = host(provider, { judge: answering(0.05).judge })
    const r = createRun(factory(steps()), 'task')
    await go(r, h)
    expect(r.status).toBe('succeeded')
    expect(stepRun(r, 'fix')).toMatchObject({ status: 'skipped' })
    expect(stepRun(r, 'fix')?.skipReason).toMatch(/answered no.*5% yes/)
    expect(provider.requests.map((q) => q.prompt)).toEqual(['review'])
    expect(judgedEvents(events)[0]).toMatchObject({ outcome: 'no', probability: 0.05 })
  })

  it('uses the limits of the condition: 0.6 is a yes when the bar is 0.5', async () => {
    const { h } = host(scripted(() => 'x'), { judge: answering(0.6).judge })
    const r = createRun(factory([step({ id: 'a', prompt: 'a' }), step({ id: 'b', prompt: 'b', when: judgedWhen('q', { yesAbove: 0.5, noBelow: 0.2 }) })]), 'task')
    await go(r, h)
    expect(stepRun(r, 'b')?.status).toBe('succeeded')
  })

  it('asks a person when the AI is not sure: approve runs the step, reject skips it, neither stops the run', async () => {
    for (const [action, status] of [['approve', 'succeeded'], ['reject', 'skipped']] as const) {
      const r = createRun(factory(steps()), 'task')
      const p = person(() => ({ action }), () => r)
      const { h, events } = host(scripted(() => 'out'), { judge: answering(0.5).judge, requestApproval: (path, gate, signal) => p.requestApproval(path, gate, signal) })
      await go(r, h)
      expect(r.status).toBe('succeeded')
      expect(stepRun(r, 'fix')?.status).toBe(status)
      expect(p.gates).toHaveLength(1)
      expect(p.gates[0]).toMatchObject({ path: 'fix', gate: 'condition' })
      expect(p.gates[0]?.text).toMatch(/not sure \(50% yes\)[\s\S]*Did the review find a blocking problem\?/)
      expect(judgedEvents(events)[0]).toMatchObject({ outcome: 'unsure', probability: 0.5 })
      expect(events.filter((e) => e.type === 'approval.resolved')).toHaveLength(1)
      if (action === 'reject') expect(stepRun(r, 'fix')?.skipReason).toMatch(/Skipped by you/)
    }
  })

  it('treats a failing service like doubt, never like a yes', async () => {
    const r = createRun(factory(steps()), 'task')
    const p = person(() => ({ action: 'reject' }), () => r)
    const { h, events } = host(scripted(() => 'out'), { judge: answering(new AppError('TypeSafe is switched off.', 'config')).judge, requestApproval: p.requestApproval })
    await go(r, h)
    expect(r.status).toBe('succeeded')
    expect(stepRun(r, 'fix')?.status).toBe('skipped')
    expect(p.gates[0]?.text).toMatch(/could not answer \(TypeSafe is switched off\.\)/)
    expect(judgedEvents(events)[0]).toMatchObject({ outcome: 'unavailable', reason: 'TypeSafe is switched off.' })
    expect(judgedEvents(events)[0]).not.toHaveProperty('probability')
  })

  it('treats a host without TypeSafe, or an answer outside 0..1, like doubt', async () => {
    for (const extra of [{}, { judge: answering(7).judge }, { judge: answering(Number.NaN).judge }]) {
      const r = createRun(factory(steps()), 'task')
      const p = person(() => ({ action: 'approve' }), () => r)
      const { h } = host(scripted(() => 'out'), { ...extra, requestApproval: p.requestApproval })
      await go(r, h)
      expect(p.gates).toHaveLength(1)
      expect(stepRun(r, 'fix')?.status).toBe('succeeded')
    }
  })

  it('skips the step when nobody is there to decide (a scheduled run), and never runs it on a failure', async () => {
    for (const judge of [answering(0.5).judge, answering(new Error('down')).judge]) {
      const r = createRun(factory(steps()), 'task', { trigger: 'schedule' })
      const p = person(() => ({ action: 'approve' }), () => r)
      const { h } = host(scripted(() => 'out'), { judge, requestApproval: p.requestApproval })
      await go(r, h)
      expect(r.status).toBe('succeeded')
      expect(p.gates).toHaveLength(0)
      expect(stepRun(r, 'fix')?.status).toBe('skipped')
      expect(stepRun(r, 'fix')?.skipReason).toMatch(/nobody was there to decide/)
    }
  })

  it('waits for a person on a scheduled run when the autonomy policy says to', async () => {
    const policy = supervisedPolicy()
    policy.unattended.whenNobody = 'wait'
    const r = createRun(factory(steps()), 'task', { trigger: 'schedule', autonomy: policy })
    const p = person(() => ({ action: 'approve' }), () => r)
    await go(r, host(scripted(() => 'out'), { judge: answering(0.5).judge, requestApproval: p.requestApproval }).h)
    expect(p.gates).toHaveLength(1)
    expect(stepRun(r, 'fix')?.status).toBe('succeeded')
  })

  it('fails the run for a condition that cannot be used (no question, limits the wrong way round)', async () => {
    for (const when of [judgedWhen('   '), judgedWhen('q', { yesAbove: 0.2, noBelow: 0.8 })]) {
      const r = createRun(factory([step({ id: 'a', prompt: 'a' }), step({ id: 'b', prompt: 'b', when })]), 'task')
      const j = answering(0.9)
      await go(r, host(scripted(() => 'x'), { judge: j.judge }).h)
      expect(r.status).toBe('failed')
      expect(stepRun(r, 'b')?.status).toBe('failed')
      expect(j.asked).toHaveLength(0)
    }
  })

  it('does not ask when the step it reads has no output', async () => {
    const j = answering(0.9)
    const r = createRun(factory([step({ id: 'a', prompt: 'a' }), step({ id: 'b', prompt: 'b', when: { ...judgedWhen(), source: 'ghost' } })]), 'task')
    await go(r, host(scripted(() => 'x'), { judge: j.judge }).h)
    expect(stepRun(r, 'b')).toMatchObject({ status: 'skipped', skipReason: expect.stringMatching(/has no output/) })
    expect(j.asked).toHaveLength(0)
  })

  it('stops asking when the run is cancelled', async () => {
    const controller = new AbortController()
    const judge: Judge = { noul: ({ signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new AppError('cancelled', 'cancelled')))) }
    const r = createRun(factory(steps()), 'task')
    const { h } = host(scripted(() => 'x'), { judge })
    const done = go(r, h, controller.signal)
    await new Promise((resolve) => setTimeout(resolve, 20))
    controller.abort()
    await done
    expect(r.status).toBe('cancelled')
    expect(stepRun(r, 'fix')?.status).not.toBe('failed')
  })

  it('works inside a parallel group, each child judged on the same input', async () => {
    const j = answering((q) => (q.startsWith('yes') ? 0.9 : 0.1))
    const r = createRun(
      factory([
        step({ id: 'a', prompt: 'a' }),
        step({ id: 'par', prompt: '', kind: 'parallel', steps: [step({ id: 'x', prompt: 'x', when: judgedWhen('yes?') }), step({ id: 'y', prompt: 'y', when: judgedWhen('no?') })] })
      ]),
      'task'
    )
    await go(r, host(scripted(() => 'out'), { judge: j.judge }).h)
    expect(r.status).toBe('succeeded')
    expect(stepRun(r, 'par/x')?.status).toBe('succeeded')
    expect(stepRun(r, 'par/y')?.status).toBe('skipped')
  })
})

describe('judged stop of a loop', () => {
  const loop = (stop: object | undefined, extra: object = {}) =>
    step({ id: 'fixloop', prompt: '', kind: 'loop', maxIterations: 4, ...(stop ? { stopWhenJudged: stop as never } : {}), ...extra, steps: [step({ id: 'work', prompt: 'work' })] })

  it('stops after the pass where the AI says yes', async () => {
    const j = answering((_q, _t, n) => (n >= 2 ? 0.95 : 0.1))
    const r = createRun(factory([loop({ question: 'Is it done?' })]), 'task')
    // Each pass writes something new, as a real loop does: the same question about the same text is answered once (see above).
    const { h, events } = host(scripted((_q, call) => `pass output ${call}`), { judge: j.judge })
    await go(r, h)
    expect(r.status).toBe('succeeded')
    expect(stepRun(r, 'fixloop')?.loopEnd).toEqual({ reason: 'judged', iterations: 2, stopQuestion: 'Is it done?' })
    expect(stepRun(r, 'fixloop#3/work')).toBeUndefined()
    expect(j.asked).toEqual([{ question: 'Is it done?', text: 'pass output 1' }, { question: 'Is it done?', text: 'pass output 2' }])
    expect(judgedEvents(events).map((e) => e.outcome)).toEqual(['no', 'yes'])
  })

  it('runs every pass when the AI keeps saying no, and says so', async () => {
    const r = createRun(factory([loop({ question: 'Is it done?' })]), 'task')
    await go(r, host(scripted(() => 'x'), { judge: answering(0.0).judge }).h)
    expect(stepRun(r, 'fixloop')?.loopEnd).toEqual({ reason: 'limit', iterations: 4, stopQuestion: 'Is it done?' })
  })

  it('checks the text first, and then does not ask', async () => {
    const j = answering(0.0)
    const r = createRun(factory([loop({ question: 'Is it done?' }, { stopWhen: 'LGTM' })]), 'task')
    await go(r, host(scripted(() => 'LGTM'), { judge: j.judge }).h)
    expect(stepRun(r, 'fixloop')?.loopEnd).toMatchObject({ reason: 'stop-text', iterations: 1 })
    expect(j.asked).toHaveLength(0)
  })

  it('asks a person when unsure: approve stops, reject goes on', async () => {
    for (const [action, iterations, reason] of [['approve', 1, 'judged'], ['reject', 4, 'limit']] as const) {
      const r = createRun(factory([loop({ question: 'Is it done?' })]), 'task')
      const p = person(() => ({ action }), () => r)
      await go(r, host(scripted(() => 'x'), { judge: answering(0.5).judge, requestApproval: p.requestApproval }).h)
      expect(r.status).toBe('succeeded')
      expect(stepRun(r, 'fixloop')?.loopEnd).toMatchObject({ reason, iterations })
      expect(p.gates[0]).toMatchObject({ path: 'fixloop', gate: 'condition' })
      expect(p.gates[0]?.text).toMatch(/Stop the loop after pass 1\?/)
      expect(p.gates).toHaveLength(action === 'approve' ? 1 : 4)
    }
  })

  it('goes on to the limit when nobody can decide and the AI cannot answer', async () => {
    const r = createRun(factory([loop({ question: 'Is it done?' })]), 'task', { trigger: 'ci' })
    const p = person(() => ({ action: 'approve' }), () => r)
    await go(r, host(scripted(() => 'x'), { judge: answering(new Error('down')).judge, requestApproval: p.requestApproval }).h)
    expect(r.status).toBe('succeeded')
    expect(p.gates).toHaveLength(0)
    expect(stepRun(r, 'fixloop')?.loopEnd).toMatchObject({ reason: 'limit', iterations: 4 })
  })

  it('fails the run for a rule that cannot be used', async () => {
    const r = createRun(factory([loop({ question: '' })]), 'task')
    await go(r, host(scripted(() => 'x'), { judge: answering(0.9).judge }).h)
    expect(r.status).toBe('failed')
  })
})
