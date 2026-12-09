import { describe, expect, it } from 'vitest'
import { ConditionError, MAX_JUDGED_QUESTION, MAX_REGEX_HAYSTACK, conditionRegexProblem, evaluateTextCondition, formatProbability, judgeOutcome, judgedConditionProblem } from '../src/shared/condition-helpers'
import type { Condition } from '../src/shared/domain'

describe('conditionRegexProblem', () => {
  it.each(['(a+)+', '(a*)*', '(?:\\w+\\s?)+', '(x{2,})*', '((a+)b)+', '(a+){2,5}'])('refuses nested repetition in %s', (source) => {
    expect(conditionRegexProblem(source)).toMatch(/nested repetition/)
  })

  it.each(['^done$', '(ok|fine)+', '(a+)?', 'a+b*', '[(+]+', '\\(a+\\)+', '(a\\+)+', 'PASS(ED)?'])('accepts %s', (source) => {
    expect(conditionRegexProblem(source)).toBeUndefined()
  })

  it('refuses invalid and over-long patterns', () => {
    expect(conditionRegexProblem('(')).toMatch(/invalid/)
    expect(conditionRegexProblem('a'.repeat(501))).toMatch(/too long/)
  })

  it('stays fast on long unbalanced input', () => {
    const started = performance.now()
    conditionRegexProblem('('.repeat(250) + '+'.repeat(250))
    expect(performance.now() - started).toBeLessThan(50)
  })
})

describe('judgedConditionProblem', () => {
  it('accepts a question with sensible limits', () => {
    expect(judgedConditionProblem('Is it done?', 0.7, 0.3)).toBeUndefined()
    expect(judgedConditionProblem('Is it done?', 0.5, 0.5)).toBeUndefined()
    expect(judgedConditionProblem('Is it done?', 1, 0)).toBeUndefined()
  })

  it('refuses a missing or over-long question', () => {
    expect(judgedConditionProblem(undefined, 0.7, 0.3)).toMatch(/Write the question/)
    expect(judgedConditionProblem('   ', 0.7, 0.3)).toMatch(/Write the question/)
    expect(judgedConditionProblem('q'.repeat(MAX_JUDGED_QUESTION + 1), 0.7, 0.3)).toMatch(/too long/)
  })

  it('refuses limits that are not probabilities or are the wrong way round', () => {
    for (const [yes, no] of [[1.1, 0.3], [0.7, -0.1], [Number.NaN, 0.3], [0.7, Number.POSITIVE_INFINITY]] as const)
      expect(judgedConditionProblem('q', yes, no)).toMatch(/between 0 and 1/)
    expect(judgedConditionProblem('q', 0.3, 0.7)).toMatch(/cannot be above/)
  })
})

describe('judgeOutcome', () => {
  it('is yes at or above the yes limit, no at or below the no limit, unsure between', () => {
    expect(judgeOutcome(0.7, 0.7, 0.3)).toBe('yes')
    expect(judgeOutcome(1, 0.7, 0.3)).toBe('yes')
    expect(judgeOutcome(0.3, 0.7, 0.3)).toBe('no')
    expect(judgeOutcome(0, 0.7, 0.3)).toBe('no')
    expect(judgeOutcome(0.5, 0.7, 0.3)).toBe('unsure')
    expect(judgeOutcome(0.69, 0.7, 0.3)).toBe('unsure')
  })

  it('never turns something that is not a probability into a yes or a no', () => {
    for (const p of [Number.NaN, -0.1, 1.2, Number.POSITIVE_INFINITY]) expect(judgeOutcome(p, 0.7, 0.3)).toBe('unsure')
  })

  it('formats a probability as a percentage', () => {
    expect(formatProbability(0.824)).toBe('82%')
    expect(formatProbability(1)).toBe('100%')
  })
})

describe('evaluateTextCondition (one rule for the engine and the dev:ui mock)', () => {
  const outputs = new Map([['plan', 'The Plan is READY']])
  const when = (patch: Partial<Condition>): Condition => ({ source: 'previous', op: 'contains', value: 'ready', ...patch }) as Condition

  it('contains and not-contains ignore case and read the previous output by default', () => {
    expect(evaluateTextCondition(when({}), 'all Ready', outputs)).toEqual({ pass: true })
    expect(evaluateTextCondition(when({ op: 'not-contains' }), 'all Ready', outputs)).toMatchObject({ pass: false, reason: expect.stringContaining('previous not contains "ready"') })
  })

  it('reads another step by id', () => {
    expect(evaluateTextCondition(when({ source: 'plan' }), 'unrelated', outputs)).toEqual({ pass: true })
  })

  it('is not met, with a reason, when the source step has no output', () => {
    expect(evaluateTextCondition(when({ source: 'nope' }), 'x', outputs)).toEqual({ pass: false, reason: 'Condition not met: step "nope" has no output.' })
  })

  it('matches a regex, case-insensitively, over at most 200 000 characters', () => {
    expect(evaluateTextCondition(when({ op: 'matches', value: '^ok\\b' }), 'OK then', outputs).pass).toBe(true)
    expect(evaluateTextCondition(when({ op: 'matches', value: 'tail' }), 'x'.repeat(MAX_REGEX_HAYSTACK) + 'tail', outputs).pass).toBe(false)
  })

  it('throws a ConditionError for a pattern that cannot be used, instead of quietly skipping the step', () => {
    expect(() => evaluateTextCondition(when({ op: 'matches', value: '(' }), 'x', outputs)).toThrow(ConditionError)
    expect(() => evaluateTextCondition(when({ op: 'matches', value: '(a+)+' }), 'x', outputs)).toThrow(/nested repetition/)
  })
})
