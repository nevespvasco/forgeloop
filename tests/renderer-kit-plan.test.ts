import { describe, expect, it } from 'vitest'
import type { Step } from '../src/shared/domain'
import { applyPlanEdits, toPlanSteps } from '../src/renderer/src/kit/plan'

const step = (id: string, title: string): Step => ({ id, title, kind: 'generate', prompt: id }) as unknown as Step

describe('the drafted plan in the kit', () => {
  it('shows each step with its kind', () => {
    expect(toPlanSteps([step('a', 'Plan')], () => 'Generate')).toEqual([{ id: 'a', title: 'Plan', description: 'Generate' }])
  })

  it('keeps the drafted steps in their new order and with their new titles', () => {
    const drafted = [step('a', 'Plan'), step('b', 'Build'), step('c', 'Test')]
    const edited = [{ id: 'c', title: 'Run the tests' }, { id: 'a', title: 'Plan' }]
    const out = applyPlanEdits(drafted, edited, (title) => step('new', title))
    expect(out.map((s) => [s.id, s.title])).toEqual([['c', 'Run the tests'], ['a', 'Plan']])
    expect(out[0]?.prompt).toBe('c')
  })

  it('makes a step of its own for one the person added', () => {
    const out = applyPlanEdits([step('a', 'Plan')], [{ id: 'a', title: 'Plan' }, { id: 'x1', title: 'Deploy' }], (title) => step('n', title))
    expect(out.map((s) => s.title)).toEqual(['Plan', 'Deploy'])
    expect(out[1]?.id).toBe('n')
  })
})
