import { describe, expect, it } from 'vitest'
import type { Step } from '@shared/domain'
import {
  afterOpenSummary,
  conditionSummary,
  runsOnSummary,
  stepHeadline,
  timeLimitSummary
} from '../src/renderer/src/lib/stepSummary'
import { createStep } from '../src/renderer/src/lib/steps'

describe('step summaries', () => {
  it('describes conditions, with and without a readable source', () => {
    expect(conditionSummary(undefined)).toBe('Always')
    expect(conditionSummary({ source: 'previous', op: 'contains', value: 'LGTM' })).toBe('Only when Previous output contains “LGTM”')
    expect(conditionSummary({ source: 's1', op: 'matches', value: '^ok' }, () => 'Plan output')).toBe('Only when Plan output matches a pattern (regex) /^ok/')
  })

  it('describes where a command runs and its limits', () => {
    expect(runsOnSummary({})).toBe('This computer')
    expect(runsOnSummary({ target: { kind: 'browser', browser: 'firefox', headless: true, keep: 'step', bootTimeoutSec: 60 } })).toBe('Firefox (headless)')
    expect(timeLimitSummary(300)).toBe('5 min')
    expect(timeLimitSummary(90)).toBe('90 s')
    expect(timeLimitSummary(7200)).toBe('2 h')
  })

  it('describes what happens after a pull request is opened', () => {
    expect(afterOpenSummary({})).toBe('Does nothing more')
    expect(afterOpenSummary({ afterOpen: { follow: true, autoFix: false } })).toBe('Follows its checks')
    expect(afterOpenSummary({ afterOpen: { follow: true, autoFix: true } })).toMatch(/proposes a fix/)
  })

  it('builds the collapsed card lines', () => {
    const command: Step = { ...createStep('command'), command: 'npm test' }
    expect(stepHeadline(command, () => '')).toBe('$ npm test')
    expect(stepHeadline(createStep('loop'), () => '')).toMatch(/^Repeats 2 steps, up to 3 times, stops at “LGTM”/)
    expect(stepHeadline(createStep('parallel'), () => '')).toMatch(/at the same time$/)
  })
})
