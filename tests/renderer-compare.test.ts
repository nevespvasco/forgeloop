import { describe, expect, it } from 'vitest'
import { figuresOf, pairSteps, relativeDelta } from '../src/renderer/src/lib/compareRuns'

const s = (path: string, extra: object = {}) => ({ path, stepId: path.split('/').pop() as string, title: path, kind: 'model', status: 'succeeded', output: '', ...extra }) as never

describe('pairSteps', () => {
  it('pairs by step id, keeps extras from both sides and pairs loop iterations by path', () => {
    const left = [s('a'), s('b'), s('loop#1/x', { iteration: 1 }), s('loop#2/x', { iteration: 2 })]
    const right = [s('b'), s('c'), s('loop#1/x', { iteration: 1 })]
    const pairs = pairSteps(left, right)
    expect(pairs.map((p) => [p.key, !!p.left, !!p.right])).toEqual([
      ['a', true, false],
      ['b', true, true],
      ['loop#1/x', true, true],
      ['loop#2/x', true, false],
      ['c', false, true]
    ])
  })
})

describe('figures', () => {
  it('reads duration, tokens and cost, and relative change', () => {
    expect(figuresOf({ startedAt: 1000, finishedAt: 4000, usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.5 } })).toEqual({ durationMs: 3000, tokens: 15, costUsd: 0.5 })
    expect(figuresOf({ startedAt: 1, usage: { inputTokens: 0, outputTokens: 0 } }).durationMs).toBeUndefined()
    expect(relativeDelta(100, 150)).toBe('+50%')
    expect(relativeDelta(100, 95)).toBe('−5%')
    expect(relativeDelta(100, 100)).toBe('same')
    expect(relativeDelta(0, 5)).toBe('')
    expect(relativeDelta(undefined, 5)).toBe('')
  })
})

import { dropIndex } from '../src/renderer/src/lib/steps'

describe('dropIndex', () => {
  const mids = [10, 30, 50, 70]
  it('maps the pointer to the index the step ends up at', () => {
    expect(dropIndex(mids, 0, 2)).toBe(0)
    expect(dropIndex(mids, 100, 0)).toBe(3)
    expect(dropIndex(mids, 40, 0)).toBe(1)
    expect(dropIndex(mids, 40, 3)).toBe(2)
    expect(dropIndex(mids, 20, 1)).toBe(1)
    expect(dropIndex([], 5, 0)).toBe(0)
  })
})

import { applySuggestion } from '../src/renderer/src/lib/promptRefine'
import { cleanRefinement } from '../src/core/planner'

describe('applySuggestion', () => {
  const s = { original: 'bbb', start: 4, end: 7, text: 'NEW' }
  it('replaces or appends after the selection', () => {
    expect(applySuggestion('aaa bbb ccc', s, 'replace')).toBe('aaa NEW ccc')
    expect(applySuggestion('aaa bbb ccc', s, 'append')).toBe('aaa bbb\nNEW ccc')
  })
  it('puts it at the end when the text under the range changed', () => {
    expect(applySuggestion('aaa XXX ccc', s, 'replace')).toBe('aaa XXX ccc\nNEW')
    expect(applySuggestion('', s, 'replace')).toBe('NEW')
  })
})

describe('cleanRefinement', () => {
  it('trims, removes a fence the model added and bounds the length', () => {
    expect(cleanRefinement('  ```text\nhello\n```  ')).toBe('hello')
    expect(cleanRefinement('x'.repeat(20_000)).length).toBe(16_000)
  })
})
