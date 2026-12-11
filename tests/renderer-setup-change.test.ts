import { describe, expect, it } from 'vitest'
import type { Condition, Factory, Step } from '../src/shared/domain'
import { applySetupChange, applyStepEdit, nameFromTask } from '../src/renderer/src/lib/factoryFlow'
import { step } from './engine-helpers'

const when = (source: string): Condition => ({ source, op: 'contains', value: 'x' })
const s = (id: string, extra: Partial<Step> = {}): Step => step({ id, kind: 'generate', prompt: id, ...extra })
const factory = (steps: Step[]): Factory => ({ id: 'f', name: 'F', steps }) as unknown as Factory
const whens = (f: Factory): Record<string, string | undefined> => Object.fromEntries(f.steps.map((x) => [x.id, x.when?.source]))

describe('applySetupChange keeps conditions that can still run', () => {
  it('keeps a condition on a step that ticks along with its source', () => {
    const out = applySetupChange(factory([]), { steps: { mode: 'append', steps: [s('a'), s('b', { when: when('a') }), s('c', { when: when('previous') })] } })
    expect(whens(out)).toEqual({ a: undefined, b: 'a', c: 'previous' })
  })

  it('drops a condition whose source step was left out', () => {
    const out = applySetupChange(factory([]), { steps: { mode: 'append', steps: [s('b', { when: when('a') }), s('c', { when: when('b') })] } })
    expect(whens(out)).toEqual({ b: undefined, c: 'b' })
  })

  it('drops "previous" on the first step, but keeps it after existing steps', () => {
    expect(whens(applySetupChange(factory([s('old')]), { steps: { mode: 'replace', steps: [s('a', { when: when('previous') })] } }))).toEqual({ a: undefined })
    expect(whens(applySetupChange(factory([s('old')]), { steps: { mode: 'append', steps: [s('a', { when: when('previous') })] } }))).toEqual({ old: undefined, a: 'previous' })
  })

  it('drops a condition on a step that comes later, and one that pointed at a replaced step', () => {
    const out = applySetupChange(factory([s('old')]), { steps: { mode: 'replace', steps: [s('a', { when: when('b') }), s('b', { when: when('old') })] } })
    expect(whens(out)).toEqual({ a: undefined, b: undefined })
  })

  it('does not touch the factory when nothing was chosen', () => {
    const base = factory([s('old', { when: when('gone') })])
    expect(applySetupChange(base, {}).steps).toEqual(base.steps)
  })
})

describe('applyStepEdit adds or changes one step without touching the rest', () => {
  const ids = (f: Factory): string[] => f.steps.map((x) => x.id)

  it('inserts after a position, at the start, and at the end', () => {
    const base = factory([s('a'), s('b'), s('c')])
    expect(ids(applyStepEdit(base, { kind: 'insert', after: 0, steps: [s('x'), s('y')] }))).toEqual(['a', 'x', 'y', 'b', 'c'])
    expect(ids(applyStepEdit(base, { kind: 'insert', after: null, steps: [s('x')] }))).toEqual(['x', 'a', 'b', 'c'])
    expect(ids(applyStepEdit(base, { kind: 'insert', after: 2, steps: [s('x')] }))).toEqual(['a', 'b', 'c', 'x'])
    expect(ids(applyStepEdit(base, { kind: 'insert', after: 99, steps: [s('x')] }))).toEqual(['a', 'b', 'c', 'x'])
    expect(ids(base)).toEqual(['a', 'b', 'c']) // pure
  })

  it('keeps a condition on an earlier step, and drops one on a later step or on "previous" at the start', () => {
    const base = factory([s('a'), s('b'), s('c')])
    expect(whens(applyStepEdit(base, { kind: 'insert', after: 1, steps: [s('x', { when: when('a') })] })).x).toBe('a')
    expect(whens(applyStepEdit(base, { kind: 'insert', after: 0, steps: [s('x', { when: when('c') })] })).x).toBeUndefined()
    expect(whens(applyStepEdit(base, { kind: 'insert', after: null, steps: [s('x', { when: when('previous') })] })).x).toBeUndefined()
    expect(whens(applyStepEdit(base, { kind: 'insert', after: 0, steps: [s('x', { when: when('previous') })] })).x).toBe('previous')
  })

  it('replaces one step in place, keeping its id (so later conditions still work) and its skipped state', () => {
    const base = factory([s('a'), s('b', { disabled: true }), s('c', { when: when('b') })])
    const out = applyStepEdit(base, { kind: 'change', index: 1, step: s('fresh', { prompt: 'new text' }) })
    expect(ids(out)).toEqual(['a', 'b', 'c'])
    expect(out.steps[1]).toMatchObject({ prompt: 'new text', disabled: true })
    expect(whens(out).c).toBe('b')
    expect(out.steps[0]).toBe(base.steps[0])
    expect(out.steps[2]).toBe(base.steps[2])
  })

  it('drops a replacement condition that points at a later step', () => {
    const base = factory([s('a'), s('b'), s('c')])
    const out = applyStepEdit(base, { kind: 'change', index: 1, step: s('n', { when: when('c') }) })
    expect(whens(out).b).toBeUndefined()
  })

  it('ignores a change for a step that is not there', () => {
    const base = factory([s('a')])
    expect(applyStepEdit(base, { kind: 'change', index: 4, step: s('x') })).toBe(base)
  })
})

describe('nameFromTask', () => {
  it('uses the first non-empty line, without trailing punctuation', () => {
    expect(nameFromTask('\n  Add input validation to signup.\nWith tests')).toBe('Add input validation to signup')
  })
  it('cuts a long line at a word, and falls back when there is nothing', () => {
    const name = nameFromTask('Refactor the billing module so that every invoice line is computed in one place and tested')
    expect(name.length).toBeLessThanOrEqual(60)
    expect(name.endsWith(' ')).toBe(false)
    expect(nameFromTask('   ')).toBe('New factory')
  })
})
