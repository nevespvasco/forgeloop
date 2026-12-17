import { describe, expect, it } from 'vitest'
import type { Step } from '../src/shared/domain'
import { autonomousPolicy } from '../src/shared/autonomy-helpers'
import { evaluateTextCondition, gateAnswersOf } from '../src/shared/condition-helpers'
import { createRun, executeRun, type EngineHost } from '../src/core/engine/engine'
import { factory, host, scripted, step, type ApprovalDecision } from './engine-helpers'

const choices = [
  { value: 'approved', label: 'Approve the spec' },
  { value: 'revise', label: 'Send it back' }
]
const go = (steps: Step[], h: EngineHost, options: Parameters<typeof createRun>[2] = {}) =>
  executeRun({ run: createRun(factory(steps), 'task', options), host: h, signal: new AbortController().signal, retryDelayMs: 1 })

describe('a gate that opens only when its condition holds (ADR-0145)', () => {
  it('pauses after the step only when the output matches, and before it only when the input does', async () => {
    const asked: string[] = []
    const requestApproval: EngineHost['requestApproval'] = async (path, gate) => {
      asked.push(`${gate}:${path}`)
      return { action: 'approve' }
    }
    const provider = scripted((req) => (req.prompt === 'spec' ? 'changes the database schema' : 'small text change'))
    const steps = [
      step({ id: 'spec', prompt: 'spec', gate: 'after', gateWhen: { source: 'previous', op: 'contains', value: 'schema' } }),
      step({ id: 'copy', prompt: 'copy', gate: 'after', gateWhen: { source: 'previous', op: 'contains', value: 'schema' } }),
      step({ id: 'last', prompt: 'last', gate: 'before', gateWhen: { source: 'previous', op: 'contains', value: 'schema' } })
    ]
    const r = await go(steps, host(provider, { requestApproval }).h)
    expect(r.status).toBe('succeeded')
    expect(asked).toEqual(['after:spec'])
  })

  it('never changes the gates the app always opens', async () => {
    const asked: string[] = []
    const { h } = host(scripted(() => 'x'), {
      requestApproval: async (path, gate) => {
        asked.push(`${gate}:${path}`)
        return { action: 'approve' }
      }
    })
    const cmd: Step = { ...step({ id: 'cmd', prompt: '' }), kind: 'command', command: 'true', gate: 'before', gateWhen: { source: 'previous', op: 'contains', value: 'never there' } }
    await go([cmd], h)
    expect(asked).toEqual(['before:cmd'])
  })
})

describe('a gate where a person picks an answer (ADR-0145)', () => {
  const flow = (): Step[] => [
    step({ id: 'spec', prompt: 'spec', gate: 'after', gateChoices: choices }),
    { ...step({ id: 'again', prompt: '' }), kind: 'route', routes: [{ to: 'spec', when: { source: 'spec', op: 'contains', value: 'revise', of: 'gate' } }] },
    step({ id: 'build', prompt: 'build' })
  ]

  it('keeps the choice on the step, and a later condition reads it', async () => {
    const picks = ['revise', 'approved']
    const { h, events } = host(scripted(() => 'a spec'), { requestApproval: async () => ({ action: 'approve', choice: picks.shift() }) })
    const r = await go(flow(), h)
    expect(r.status).toBe('succeeded')
    expect(r.stepRuns.map((s) => `${s.path}${s.gateAnswer ? `=${s.gateAnswer}` : ''}`)).toEqual(['spec=revise', 'again', 'spec@2=approved', 'again@2', 'build'])
    expect(events.filter((e) => e.type === 'approval.resolved').map((e) => (e as { choice?: string }).choice)).toEqual(['revise', 'approved'])
  })

  it('asks again when the answer is not one of the choices', async () => {
    const answers: ApprovalDecision[] = [{ action: 'approve' }, { action: 'approve', choice: 'yes please' }, { action: 'approve', choice: 'approved' }]
    let asked = 0
    const { h } = host(scripted(() => 'a spec'), {
      requestApproval: async () => {
        asked++
        return answers.shift() ?? { action: 'reject' }
      }
    })
    const r = await go([step({ id: 'spec', prompt: 'spec', gate: 'after', gateChoices: choices })], h)
    expect(asked).toBe(3)
    expect(r.stepRuns[0]?.gateAnswer).toBe('approved')
  })

  it('is never settled by a policy, and fails when nobody is there to choose', async () => {
    const asked: string[] = []
    const { h } = host(scripted(() => 'a spec'), {
      requestApproval: async (path) => {
        asked.push(path)
        return { action: 'approve', choice: 'approved' }
      },
      autonomy: { paused: () => false, runChecks: async () => true }
    })
    const policy = autonomousPolicy()
    policy.gates.checks = ['npm test']
    const attended = await go([step({ id: 'spec', prompt: 'spec', gate: 'after', gateChoices: choices })], h, { trigger: 'manual', autonomy: policy })
    expect(asked).toEqual(['spec'])
    expect(attended.stepRuns[0]?.gateAnswer).toBe('approved')

    const nobody = await go([step({ id: 'spec', prompt: 'spec', gate: 'after', gateChoices: choices })], h, { trigger: 'schedule', autonomy: policy })
    expect(nobody.status).toBe('failed')
    expect(nobody.error).toContain('"spec" needs a person to choose, and nobody was there.')
    expect(asked).toEqual(['spec'])
  })
})

describe('conditions on a person’s choice', () => {
  it('compare the stored value, refuse an AI judgement, and fail without an answer', () => {
    const answers = gateAnswersOf([{ stepId: 'spec', gateAnswer: 'revise' }, { stepId: 'spec', gateAnswer: 'approved' }])
    expect(answers.get('spec')).toBe('approved')
    expect(evaluateTextCondition({ source: 'spec', op: 'contains', value: 'approved', of: 'gate' }, 'previous text', new Map(), answers).pass).toBe(true)
    expect(evaluateTextCondition({ source: 'other', op: 'contains', value: 'x', of: 'gate' }, '', new Map(), answers)).toMatchObject({ pass: false })
    expect(() => evaluateTextCondition({ source: 'spec', op: 'judged', value: '', of: 'gate' }, '', new Map(), answers)).toThrow(/not judged/)
  })
})

describe('choices are for model steps only (ADR-0145)', () => {
  it('a command step asks a plain approval, which shows its command, even with choices set', async () => {
    // With choices, a plain approval would be asked again and then rejected; one plain approval is enough here.
    const answers: ApprovalDecision[] = [{ action: 'approve' }, { action: 'reject' }]
    let asked = 0
    const { h } = host(scripted(() => 'x'), {
      requestApproval: async () => {
        asked++
        return answers.shift() ?? { action: 'reject' }
      }
    })
    const cmd: Step = { ...step({ id: 'cmd', prompt: '' }), kind: 'command', command: 'true', gate: 'before', gateChoices: choices }
    const r = await executeRun({
      run: createRun({ ...factory([cmd]), context: { include: [], exclude: [], maxBytes: 1000, includeTree: false, projectPath: '/proj' } }, 'task'),
      host: h,
      signal: new AbortController().signal
    })
    expect(r.error).toBeUndefined()
    expect(asked).toBe(1)
    expect(r.stepRuns[0]?.gateAnswer).toBeUndefined()
  })
})
