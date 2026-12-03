import { describe, expect, it } from 'vitest'
import type { Step } from '@shared/domain'
import { TEMPLATES } from '../src/core/templates'
import { flattenSteps, lintContextFor } from '../src/renderer/src/lib/steps'
import { lintTemplate, type LintContext } from '../src/renderer/src/lib/templateLint'

const ctx = (overrides: Partial<LintContext> = {}): LintContext => ({
  currentId: 'b',
  earlierStepIds: new Set(['a']),
  allStepIds: new Set(['a', 'b', 'c']),
  inLoop: false,
  ...overrides
})

describe('lintTemplate', () => {
  it('accepts known variables and earlier step outputs, with or without spaces', () => {
    expect(lintTemplate('{{input}} {{ memory }} {{files}} {{previous}} {{steps.a.output}}', ctx())).toEqual([])
  })

  it('flags unknown variables with line numbers', () => {
    const [issue] = lintTemplate('ok\n{{nope}}', ctx())
    expect(issue).toMatchObject({ token: '{{nope}}', line: 2 })
    expect(issue?.message).toMatch(/Unknown variable/)
  })

  it('flags references to later steps, missing steps and the step itself', () => {
    const messages = lintTemplate('{{steps.c.output}} {{steps.zzz.output}} {{steps.b.output}}', ctx()).map((i) => i.message)
    expect(messages[0]).toMatch(/runs later/)
    expect(messages[1]).toMatch(/No step/)
    expect(messages[2]).toMatch(/own output/)
  })

  it('lets a step inside a loop read its own output from the previous iteration, but not outside a loop', () => {
    expect(lintTemplate('{{steps.b.output}}', ctx({ inLoop: true }))).toEqual([])
    expect(lintTemplate('{{steps.b.output}}', ctx())[0]?.message).toMatch(/own output/)
  })

  it('lets a loop body step read a later step of the same body (previous round), but not a later step elsewhere', () => {
    const inLoop = ctx({ inLoop: true, loopBodyIds: new Set(['b', 'c']), allStepIds: new Set(['a', 'b', 'c', 'd']) })
    expect(lintTemplate('{{steps.c.output}}', inLoop)).toEqual([])
    expect(lintTemplate('{{steps.d.output}}', inLoop)[0]?.message).toMatch(/runs later/)
    expect(lintTemplate('{{steps.c.output}}', ctx())[0]?.message).toMatch(/runs later/)
  })

  it('has no warnings for the self-reference in the shipped "Implement a feature" refine step', () => {
    const steps = TEMPLATES.find((t) => t.id === 'feature')?.steps ?? []
    const refine = flattenSteps(steps).find((f) => f.step.id === 'refine')
    expect(refine?.loopId).toBe('polish')
    expect(lintTemplate(refine?.step.prompt ?? '', lintContextFor(steps, 'refine'))).toEqual([])
  })

  it('reports nothing for any step of any shipped template', () => {
    for (const template of TEMPLATES) {
      for (const { step } of flattenSteps(template.steps)) {
        const issues = lintTemplate(step.prompt, lintContextFor(template.steps, step.id))
        expect({ template: template.id, step: step.id, issues }).toEqual({ template: template.id, step: step.id, issues: [] })
      }
    }
  })

  it('only allows {{iteration}} inside loops', () => {
    expect(lintTemplate('{{iteration}}', ctx())).toHaveLength(1)
    expect(lintTemplate('{{iteration}}', ctx({ inLoop: true }))).toHaveLength(0)
  })

  it('reports an unclosed opening brace pair', () => {
    expect(lintTemplate('before {{input and more', ctx())[0]?.message).toMatch(/Unclosed/)
  })
})

describe('flattenSteps', () => {
  it('places loop bodies right after their loop and records the loop id', () => {
    const base = { prompt: '', system: '', gate: 'none', remember: false, disabled: false } as const
    const steps: Step[] = [
      { ...base, id: 'a', title: 'A', kind: 'plan' },
      { ...base, id: 'l', title: 'L', kind: 'loop', steps: [{ ...base, id: 'x', title: 'X', kind: 'review' }] },
      { ...base, id: 'z', title: 'Z', kind: 'document' }
    ]
    expect(flattenSteps(steps).map((f) => [f.step.id, f.loopId])).toEqual([
      ['a', undefined],
      ['l', undefined],
      ['x', 'l'],
      ['z', undefined]
    ])
  })
})
