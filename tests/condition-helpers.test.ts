import { describe, expect, it } from 'vitest'
import { conditionRegexProblem } from '../src/shared/condition-helpers'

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
