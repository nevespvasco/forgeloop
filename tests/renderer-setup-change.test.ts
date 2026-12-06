import { describe, expect, it } from 'vitest'
import type { Condition, Factory, Step } from '../src/shared/domain'
import { applySetupChange } from '../src/renderer/src/lib/factoryFlow'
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
