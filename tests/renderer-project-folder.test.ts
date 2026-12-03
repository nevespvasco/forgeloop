import { describe, expect, it } from 'vitest'
import type { Factory, Step } from '@shared/domain'
import { TEMPLATES } from '../src/core/templates'
import { describeMissingFolder, folderBlocksRun, missingFolderUses, stepFolderNeeds, stepsUsingFolder } from '../src/renderer/src/lib/projectFolder'

const base = { system: '', gate: 'none', remember: false, disabled: false } as const
const step = (s: Partial<Step> & Pick<Step, 'id'>): Step => ({ ...base, title: s.id.toUpperCase(), kind: 'generate', prompt: '', ...s })
const factory = (steps: Step[], projectPath?: string): Pick<Factory, 'context' | 'steps'> => ({
  steps,
  context: { include: [], exclude: [], maxBytes: 60_000, includeTree: true, projectPath }
})

describe('stepFolderNeeds', () => {
  it('detects {{files}} and {{diff}} in the prompt or system prompt, with or without spaces', () => {
    expect(stepFolderNeeds(step({ id: 'a', prompt: 'Code:\n{{ files }}' }))).toEqual(['files'])
    expect(stepFolderNeeds(step({ id: 'a', system: '{{diff}}' }))).toEqual(['diff'])
    expect(stepFolderNeeds(step({ id: 'a', prompt: '{{input}} {{previous}} {{steps.x.output}}' }))).toEqual([])
  })

  it('detects steps that ask for files to apply via fenced blocks', () => {
    expect(stepFolderNeeds(step({ id: 'a', prompt: 'Put each file in ```ts file=src/example.ts' }))).toEqual(['artifacts'])
    expect(stepFolderNeeds(step({ id: 'a', prompt: 'Mention the file=foo pattern outside a fence' }))).toEqual([])
  })

  it('treats every command step as needing the folder (it runs there) and ignores disabled steps', () => {
    expect(stepFolderNeeds(step({ id: 'a', kind: 'command', command: 'npm test' }))).toEqual(['command'])
    expect(stepFolderNeeds(step({ id: 'a', prompt: '{{files}}', disabled: true }))).toEqual([])
  })
})

describe('stepsUsingFolder', () => {
  it('looks inside loops and parallel groups but skips the bodies of disabled containers', () => {
    const steps = [
      step({ id: 'plain', prompt: '{{input}}' }),
      step({ id: 'loop', kind: 'loop', steps: [step({ id: 'inner', prompt: '{{files}}' })] }),
      step({ id: 'off', kind: 'parallel', disabled: true, steps: [step({ id: 'skipped', prompt: '{{files}}' })] })
    ]
    expect(stepsUsingFolder(steps)).toEqual([{ stepId: 'inner', title: 'INNER', needs: ['files'] }])
  })

  it('finds the folder needs of the shipped "Implement a feature" template', () => {
    const steps = TEMPLATES.find((t) => t.id === 'feature')?.steps ?? []
    const ids = stepsUsingFolder(steps).map((u) => u.stepId)
    expect(ids).toEqual(expect.arrayContaining(['plan', 'implement', 'refine']))
  })
})

describe('missingFolderUses', () => {
  const steps = [step({ id: 'a', prompt: '{{files}}' })]
  it('is empty once a folder is chosen', () => {
    expect(missingFolderUses(factory(steps, '/work/app'))).toEqual([])
    expect(missingFolderUses(factory(steps))).toHaveLength(1)
  })

  it('is empty for factories that never touch the project', () => {
    expect(missingFolderUses(factory([step({ id: 'a', prompt: 'Write a haiku about {{input}}' })]))).toEqual([])
  })
})

describe('describeMissingFolder', () => {
  it('names each consequence once, in a fixed order', () => {
    expect(describeMissingFolder([])).toBe('')
    expect(describeMissingFolder([{ stepId: 'a', title: 'A', needs: ['files'] }])).toBe('Steps that read {{files}} fail.')
    expect(
      describeMissingFolder([
        { stepId: 'a', title: 'A', needs: ['command'] },
        { stepId: 'b', title: 'B', needs: ['files', 'artifacts'] },
        { stepId: 'c', title: 'C', needs: ['files'] }
      ])
    ).toBe('Steps that read {{files}} fail, proposed files cannot be applied and command steps fail.')
  })
})

describe('folderBlocksRun', () => {
  it('is true only for {{files}} and command steps, which stop the run without a folder', () => {
    expect(folderBlocksRun([{ stepId: 'a', title: 'A', needs: ['diff', 'artifacts'] }])).toBe(false)
    expect(folderBlocksRun([{ stepId: 'a', title: 'A', needs: ['files'] }])).toBe(true)
    expect(folderBlocksRun([{ stepId: 'a', title: 'A', needs: ['command'] }])).toBe(true)
  })
})
