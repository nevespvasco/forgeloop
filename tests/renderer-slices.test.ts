import { describe, expect, it } from 'vitest'
import type { Step, StepRun } from '@shared/domain'
import { BUILTIN_VARIABLES } from '@shared/template'
import { describeContext, describeLedger, describeLoopEnd, loopEndBadge } from '../src/renderer/src/lib/runs'
import { lintContextFor } from '../src/renderer/src/lib/steps'
import { lintTemplate } from '../src/renderer/src/lib/templateLint'
import { orchestrationOf, type PlannedStep } from '../src/editions/autopilot/renderer/src/lib/work'
import type { TaskRow } from '@autopilot/shared/types'

/** ADR-0133 in the UI: the slice ledger, the loop that ends because every slice is built, and the context against the CLI's window. */

const ledger: NonNullable<StepRun['ledger']> = {
  items: [
    { title: 'Scaffold', text: 'Scaffold' },
    { title: 'Search', text: 'Search' },
    { title: 'Queue <b>', text: 'Queue' }
  ],
  done: [0, 1],
  failedChecks: [1],
  attempts: [1, 2, 1]
}

describe('the run view', () => {
  it('lists the slices with what became of each', () => {
    expect(describeLedger(ledger)).toEqual({
      built: 2,
      total: 3,
      caption: '2 of 3 slices built, 1 with the project checks still failing',
      rows: [
        { title: '1. Scaffold', state: 'built' },
        { title: '2. Search', state: 'failing' },
        // Model text stays text: the UI renders it as a string, never as markup.
        { title: '3. Queue <b>', state: 'current' }
      ]
    })
  })

  it('says a slice loop ended because every slice was built', () => {
    expect(describeLoopEnd({ reason: 'items', iterations: 4 })).toEqual({ tone: 'success', text: 'Every slice was built, in 4 passes.' })
    expect(loopEndBadge({ reason: 'items', iterations: 4 })).toEqual({ tone: 'success', text: 'All slices built' })
  })

  it('shows the context against what the CLI fills before it compacts, when it is known', () => {
    expect(describeContext({ used: 278_000, size: 1_000_000, compactWindow: 400_000 })).toEqual({ value: 278_000, max: 400_000, text: '278k of the 400k the CLI fills before it compacts' })
    expect(describeContext({ used: 500_000, size: 1_000_000, compactWindow: 400_000 }).value).toBe(400_000)
    expect(describeContext({ used: 50_000, size: 200_000 })).toEqual({ value: 50_000, max: 200_000, text: '25% used' })
  })
})

describe('the prompt editor', () => {
  const steps: Step[] = [
    { id: 'slices', title: 'Slices', kind: 'plan', prompt: 'cut', system: '', gate: 'none', remember: false, disabled: false },
    {
      id: 'build', title: 'Build', kind: 'loop', prompt: '', system: '', gate: 'none', remember: false, disabled: false, itemsFrom: 'slices',
      steps: [{ id: 'slice', title: 'Slice', kind: 'generate', prompt: '', system: '', gate: 'none', remember: false, disabled: false }]
    },
    {
      id: 'plain', title: 'Plain', kind: 'loop', prompt: '', system: '', gate: 'none', remember: false, disabled: false,
      steps: [{ id: 'other', title: 'Other', kind: 'generate', prompt: '', system: '', gate: 'none', remember: false, disabled: false }]
    }
  ]

  it('knows the slice variables inside a slice loop, and only there', () => {
    const text = '{{each}} {{each.index}} {{each.total}} {{each.done}} {{each.todo}} {{steps.slice.notes}} {{steps.slices.notes}}'
    expect(lintTemplate(text, lintContextFor(steps, 'slice'))).toEqual([])
    const outside = lintTemplate('{{each.done}}', lintContextFor(steps, 'other'))
    expect(outside).toHaveLength(1)
    expect(outside[0]?.message).toContain('slice loop')
    expect(lintTemplate('{{steps.slices.summary}}', lintContextFor(steps, 'slice'))[0]?.message).toBe('Unknown variable {{steps.slices.summary}}.')
  })

  it('lists the new variables with the built-in ones', () => {
    expect(BUILTIN_VARIABLES).toContain('each.done')
    expect(BUILTIN_VARIABLES).toContain('each.todo')
  })
})

describe('the edition’s task page', () => {
  it('shows one card per slice under the implementing stage, with what became of each', () => {
    const sliced: PlannedStep[] = [
      { id: 'slices', title: 'Cut the task into slices', kind: 'plan' },
      { id: 'build', title: 'Build slice by slice', kind: 'loop', steps: [{ id: 'slice', title: 'Build the next slice', kind: 'generate' }, { id: 'slice-check', title: 'Project checks for this slice', kind: 'command' }] }
    ]
    const loop = { path: 'build', stepId: 'build', title: 'Build slice by slice', kind: 'loop', status: 'running', output: '', startedAt: 1000, ledger } as StepRun
    const task: TaskRow = { projectId: 'p1', taskId: 'ENG-1', title: 'Fix the login', phase: 'working', updatedAt: 1 }
    const drawn = orchestrationOf({ run: { id: 'r', startedAt: 0, factory: { steps: sliced }, stepRuns: [loop] }, task }, 10_000)
    const stage = drawn.nodes.find((n) => n.id === 'build')
    expect(stage?.name).toBe('Build slice by slice · slice 3 of 3')
    expect(stage?.task).toBe('2 of 3 slices built')
    const cards = drawn.nodes.filter((n) => n.parent === 'build')
    expect(cards.map((n) => [n.name, n.status])).toEqual([
      ['1. Scaffold', 'done'],
      ['2. Search', 'failed'],
      ['3. Queue <b>', 'running']
    ])
  })
})
