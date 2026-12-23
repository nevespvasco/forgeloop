import { describe, expect, it } from 'vitest'
import type { Step } from '../src/shared/domain'
import { neighbourOf, placeOf, withSiblings } from '../src/renderer/src/features/factories/steps/stepTree'
import { createStep } from '../src/renderer/src/lib/steps'

const step = (id: string, steps?: Step[]): Step => ({ ...createStep(steps ? 'loop' : 'plan'), id, title: id, ...(steps ? { steps } : {}) })
const tree = [step('a'), step('loop', [step('b'), step('inner', [step('c')])]), step('d')]

describe('finding and changing a step wherever it is nested', () => {
  it('says which list a step is in and what holds it', () => {
    expect(placeOf(tree, 'a')).toMatchObject({ index: 0, step: { id: 'a' } })
    expect(placeOf(tree, 'a')?.parent).toBeUndefined()
    expect(placeOf(tree, 'c')).toMatchObject({ index: 0, parent: { id: 'inner' } })
    expect(placeOf(tree, 'gone')).toBeUndefined()
  })

  it('changes only the list the step is in', () => {
    const next = withSiblings(tree, 'c', (list) => list.map((s) => ({ ...s, title: 'new' })))
    expect(placeOf(next, 'c')?.step.title).toBe('new')
    expect(next[0]).toBe(tree[0])
    expect(placeOf(next, 'b')?.step).toBe(placeOf(tree, 'b')?.step)
    expect(withSiblings(tree, 'gone', () => [])).toEqual(tree)
  })

  it('shows the next step after one is removed, else the one before, else what held it', () => {
    expect(neighbourOf(tree, 'a')).toBe('loop')
    expect(neighbourOf(tree, 'd')).toBe('loop')
    expect(neighbourOf(tree, 'c')).toBe('inner')
    expect(neighbourOf([step('only')], 'only')).toBeUndefined()
  })
})
