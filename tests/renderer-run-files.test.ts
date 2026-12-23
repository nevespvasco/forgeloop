import { describe, expect, it } from 'vitest'
import { latestPerFile } from '../src/renderer/src/lib/runs'

const file = (name: string, content: string) => ({ file: name, content })

describe('latestPerFile', () => {
  it('keeps one entry per file, the last one proposed', () => {
    const items = [file('a.ts', 'v1'), file('b.ts', 'v1'), file('a.ts', 'v2'), file('a.ts', 'v3')]
    expect(latestPerFile(items)).toEqual([file('b.ts', 'v1'), file('a.ts', 'v3')])
  })

  it('leaves a list without repeats as it is', () => {
    const items = [file('a.ts', '1'), file('b.ts', '2')]
    expect(latestPerFile(items)).toEqual(items)
  })

  it('returns nothing for nothing', () => {
    expect(latestPerFile([])).toEqual([])
  })
})

import { describeLoopEnd } from '../src/renderer/src/lib/runs'

describe('describeLoopEnd', () => {
  it('says which pass the stop text appeared in', () => {
    expect(describeLoopEnd({ reason: 'stop-text', iterations: 2, stopText: 'LGTM' })).toEqual({
      tone: 'success',
      text: 'Stopped after round 2: "LGTM" appeared in the output.'
    })
  })

  it('warns when the limit was reached without the stop text', () => {
    expect(describeLoopEnd({ reason: 'limit', iterations: 3, stopText: 'LGTM' })).toEqual({
      tone: 'warning',
      text: 'Reached the limit of 3 rounds without "LGTM" appearing, so the loop may not have finished its job.'
    })
  })

  it('is plain for a loop with no stop text', () => {
    expect(describeLoopEnd({ reason: 'completed', iterations: 2 })).toEqual({ tone: 'neutral', text: 'Ran all 2 rounds.' })
    expect(describeLoopEnd({ reason: 'judged', iterations: 2, stopQuestion: 'Is it done?' })).toEqual({ tone: 'success', text: 'Stopped after round 2: the AI said yes to “Is it done?”.' })
    expect(describeLoopEnd({ reason: 'limit', iterations: 3, stopQuestion: 'Is it done?' }).text).toMatch(/without the AI saying yes to “Is it done\?”/)
    expect(describeLoopEnd({ reason: 'limit', iterations: 3, stopText: 'LGTM', stopQuestion: 'Is it done?' }).text).toMatch(/"LGTM" appearing or the AI saying yes/)
  })

  it('uses the singular for one pass', () => {
    expect(describeLoopEnd({ reason: 'completed', iterations: 1 }).text).toBe('Ran 1 round.')
  })
})

import { loopEndBadge } from '../src/renderer/src/lib/runs'

describe('loopEndBadge', () => {
  it('is short for a loop that stopped on its text', () => {
    expect(loopEndBadge({ reason: 'stop-text', iterations: 2, stopText: 'LGTM' })).toEqual({ tone: 'success', text: 'Stopped at round 2' })
  })
  it('warns for a loop that hit its limit', () => {
    expect(loopEndBadge({ reason: 'limit', iterations: 3, stopText: 'LGTM' })).toEqual({ tone: 'warning', text: 'Limit reached' })
  })
  it('says nothing for a loop that ran every pass', () => {
    expect(loopEndBadge({ reason: 'completed', iterations: 2 })).toBeUndefined()
  })
})
