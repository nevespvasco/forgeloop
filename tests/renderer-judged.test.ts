import { describe, expect, it } from 'vitest'
import type { RunEvent, StepRun } from '@shared/domain'
import { describeEvent, eventLabel, eventTone } from '../src/renderer/src/features/history/auditDetails'
import { inferGate } from '../src/renderer/src/lib/runReducer'
import { conditionSummary, stepHeadline } from '../src/renderer/src/lib/stepSummary'
import { createStep } from '../src/renderer/src/lib/steps'
import { loopEndBadge } from '../src/renderer/src/lib/runs'
import { mockJudged } from '../src/renderer/src/api/mockRunner'

const base = { seq: 1, ts: 1, runId: 'r' } as const
const judged = (extra: Partial<Extract<RunEvent, { type: 'condition.judged' }>>): RunEvent => ({ ...base, type: 'condition.judged', path: 'fix', question: 'Is it done?', outcome: 'yes', ...extra })

describe('audit trail: judged conditions', () => {
  it('names and describes each outcome', () => {
    expect(eventLabel('condition.judged')).toBe('AI answered a condition')
    expect(describeEvent(judged({ outcome: 'yes', probability: 0.934 }))).toBe('fix · “Is it done?” → yes · 93% yes')
    expect(describeEvent(judged({ outcome: 'unsure', probability: 0.5 }))).toContain('unsure · 50% yes')
    expect(describeEvent(judged({ outcome: 'unavailable', reason: 'TypeSafe is switched off.' }))).toBe('fix · “Is it done?” → no answer (TypeSafe is switched off.)')
  })

  it('shows doubt as a warning and a clear yes as success', () => {
    expect(eventTone(judged({ outcome: 'yes' }))).toBe('success')
    expect(eventTone(judged({ outcome: 'no' }))).toBe('neutral')
    expect(eventTone(judged({ outcome: 'unsure' }))).toBe('warning')
    expect(eventTone(judged({ outcome: 'unavailable' }))).toBe('warning')
  })
})

describe('the condition gate', () => {
  const waiting = (extra: Partial<StepRun>): StepRun => ({ path: 'fix', stepId: 'fix', title: 'Fix', kind: 'custom', status: 'awaiting-approval', output: '', ...extra })

  it('is recovered from the step itself, before guessing from its command or output', () => {
    expect(inferGate(waiting({ gate: 'condition', pendingCommand: { tool: 'condition', text: 'x' } }))).toBe('condition')
    expect(inferGate(waiting({ pendingCommand: { tool: 'Bash', text: 'ls' } }))).toBe('command')
    expect(inferGate(waiting({ output: '' }))).toBe('before')
    expect(inferGate(waiting({ output: 'done' }))).toBe('after')
  })
})

describe('summaries of judged steps and loops', () => {
  it('words a judged condition', () => {
    expect(conditionSummary({ source: 'previous', op: 'judged', value: '', question: 'Did it fail?' })).toBe('Only when Previous output: AI says yes to “Did it fail?”')
  })

  it('mentions an AI stop rule on a loop, alone or next to a text', () => {
    const loop = { ...createStep('loop'), id: 'l', maxIterations: 3, stopWhen: undefined, stopWhenJudged: { question: 'Is it done?' } }
    expect(stepHeadline(loop, () => '')).toContain('stops when the AI says yes to “Is it done?”')
    expect(stepHeadline({ ...loop, stopWhen: 'LGTM' }, () => '')).toContain('stops at “LGTM” or stops when the AI says yes')
  })

  it('shows a judged stop as a success badge', () => {
    expect(loopEndBadge({ reason: 'judged', iterations: 2 })).toEqual({ tone: 'success', text: 'Stopped at round 2' })
  })
})

describe('the mock stand-in for TypeSafe', () => {
  it('is a probability that depends only on the question and the text', () => {
    const a = mockJudged('Is it done?', 'some output')
    expect(mockJudged('Is it done?', 'some output')).toEqual(a)
    expect(a.probability).toBeGreaterThanOrEqual(0)
    expect(a.probability).toBeLessThanOrEqual(1)
    expect(['yes', 'no', 'unsure']).toContain(a.outcome)
  })
})
