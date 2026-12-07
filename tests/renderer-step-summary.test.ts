import { describe, expect, it } from 'vitest'
import type { Step } from '@shared/domain'
import {
  afterOpenSummary,
  branchSummary,
  conditionSummary,
  modelSummary,
  questionsSummary,
  rememberSummary,
  reviewSummary,
  runsOnSummary,
  skillsSummary,
  stepFacts,
  stepHeadline,
  timeLimitSummary
} from '../src/renderer/src/lib/stepSummary'
import { createStep } from '../src/renderer/src/lib/steps'

describe('step summaries', () => {
  it('says whether a step may ask questions and what happens when nobody is there (ADR-0061)', () => {
    expect(questionsSummary(undefined, undefined)).toBe('Off')
    expect(questionsSummary(true, undefined)).toMatch(/uses its suggestions/)
    expect(questionsSummary(true, 'wait')).toMatch(/waits for you/)
    const asking = createStep('plan')
    expect(stepFacts({ ...asking, askQuestions: true })).toContain('may ask questions')
    expect(stepFacts(asking)).not.toContain('may ask questions')
  })

  it('describes the model choice', () => {
    expect(modelSummary({})).toBe('Automatic · model strategy')
    expect(modelSummary({ tier: 'balanced', providerId: 'p1', model: 'qwen3' }, 'Local')).toBe('Always qwen3 · Local')
    expect(modelSummary({ tier: 'strong', providerId: 'p1' }, 'Local')).toBe('Most capable · Local')
    expect(modelSummary({ providerId: 'p1' })).toBe('Automatic · p1')
  })

  it('says what each gate does, and that commands ask by default', () => {
    expect(reviewSummary('none')).toMatch(/without stopping/)
    expect(reviewSummary('before')).toMatch(/Pauses first/)
    expect(reviewSummary('after')).toMatch(/after the answer/)
    expect(reviewSummary('none', true)).toMatch(/trusts commands/)
    expect(reviewSummary('after', true)).toMatch(/Asks first/)
  })

  it('describes conditions, with and without a readable source', () => {
    expect(conditionSummary(undefined)).toBe('Always')
    expect(conditionSummary({ source: 'previous', op: 'contains', value: 'LGTM' })).toBe('Only when Previous output contains “LGTM”')
    expect(conditionSummary({ source: 's1', op: 'matches', value: '^ok' }, () => 'Plan output')).toBe('Only when Plan output matches regex /^ok/')
  })

  it('describes skills, inherited or chosen', () => {
    expect(skillsSummary(undefined, [])).toBe('Factory default (none)')
    expect(skillsSummary(undefined, ['a', 'b'])).toBe('Factory default (a, b)')
    expect(skillsSummary([], ['a'])).toBe('None')
    expect(skillsSummary(['x'], [])).toBe('x')
  })

  it('describes where a command runs and its limits', () => {
    expect(runsOnSummary({})).toBe('This computer')
    expect(runsOnSummary({ target: { kind: 'browser', browser: 'firefox', headless: true, keep: 'step', bootTimeoutSec: 60 } })).toBe('Firefox (headless)')
    expect(timeLimitSummary(300)).toBe('5 min')
    expect(timeLimitSummary(90)).toBe('90 s')
    expect(timeLimitSummary(7200)).toBe('2 h')
  })

  it('describes pull request branches and what happens after opening', () => {
    expect(branchSummary({})).toBe("Into the default branch · commits the run's changes")
    expect(branchSummary({ base: 'main', branch: 'fix/x' })).toBe('Into main · pushes fix/x as it is')
    expect(afterOpenSummary({})).toBe('Does nothing more')
    expect(afterOpenSummary({ afterOpen: { follow: true, autoFix: false } })).toBe('Follows its checks')
    expect(afterOpenSummary({ afterOpen: { follow: true, autoFix: true } })).toMatch(/proposes a fix/)
    expect(rememberSummary(false)).toBe('Off')
  })

  it('builds the collapsed card lines', () => {
    const plan: Step = { ...createStep('plan'), gate: 'after', remember: true, when: { source: 'previous', op: 'contains', value: 'x' } }
    expect(stepFacts(plan)).toEqual(['Automatic · model strategy', 'pauses after', 'conditional', 'remembers output'])
    const command: Step = { ...createStep('command'), command: 'npm test' }
    expect(stepFacts(command)).toEqual([])
    expect(stepHeadline(command, () => '')).toBe('$ npm test')
    expect(stepHeadline(createStep('loop'), () => '')).toMatch(/^Repeats 2 steps, up to 3 times, stops at “LGTM”/)
    expect(stepHeadline(createStep('parallel'), () => '')).toMatch(/at the same time$/)
    expect(stepFacts({ ...createStep('pull-request'), pullRequest: { writer: 'template', draft: true } })).toEqual(['asks before writing'])
  })
})
