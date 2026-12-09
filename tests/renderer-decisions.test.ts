import { describe, expect, it } from 'vitest'
import { moveSelection, pendingDecisions, selectionAfterRemoval } from '../src/renderer/src/lib/decisions'
import type { LiveRun } from '../src/renderer/src/lib/runReducer'

const step = (path: string, status: string, startedAt?: number) => ({ path, stepId: path, title: path, kind: 'model', status, ...(startedAt ? { startedAt } : {}) })
const live = (id: string, runStatus: string, startedAt: number, steps: ReturnType<typeof step>[], gates = {}): LiveRun =>
  ({ run: { id, factoryId: `f-${id}`, factoryName: `Factory ${id}`, status: runStatus, startedAt, stepRuns: steps, factory: { context: { projectPath: '/p' } } }, gates }) as unknown as LiveRun

describe('pendingDecisions', () => {
  it('lists open gates of waiting runs, oldest first, and ignores everything else', () => {
    const result = pendingDecisions({
      a: live('a', 'awaiting-approval', 300, [step('s1', 'succeeded'), step('s2', 'awaiting-approval', 400)], { s2: 'after' }),
      b: live('b', 'awaiting-approval', 100, [step('t1', 'awaiting-approval')]),
      c: live('c', 'running', 50, [step('u1', 'running')])
    })
    expect(result.map((d) => d.key)).toEqual(['b:t1', 'a:s2'])
    expect(result[1]?.gate).toBe('after')
    expect(result[0]?.projectPath).toBe('/p')
  })

  it('returns nothing when no run waits', () => {
    expect(pendingDecisions({})).toEqual([])
  })
})

describe('moveSelection', () => {
  it('steps without wrapping, jumps to the ends and ignores other keys', () => {
    expect(moveSelection(0, 3, 'j')).toBe(1)
    expect(moveSelection(2, 3, 'j')).toBe(2)
    expect(moveSelection(0, 3, 'k')).toBe(0)
    expect(moveSelection(2, 3, 'ArrowUp')).toBe(1)
    expect(moveSelection(1, 3, 'End')).toBe(2)
    expect(moveSelection(1, 3, 'Home')).toBe(0)
    expect(moveSelection(1, 3, 'x')).toBeUndefined()
    expect(moveSelection(0, 0, 'j')).toBeUndefined()
  })
})

describe('selectionAfterRemoval', () => {
  it('moves to the next row, else the previous one', () => {
    expect(selectionAfterRemoval(['a', 'b', 'c'], 'b', ['a', 'c'])).toBe('c')
    expect(selectionAfterRemoval(['a', 'b', 'c'], 'c', ['a', 'b'])).toBe('b')
    expect(selectionAfterRemoval(['a'], 'a', [])).toBeUndefined()
    expect(selectionAfterRemoval([], 'x', ['q'])).toBe('q')
  })
})

import { sequenceStep } from '../src/renderer/src/lib/hotkeys'

describe('sequenceStep', () => {
  it('starts on g and finishes on a known letter inside the window', () => {
    expect(sequenceStep(undefined, 'g', 1000)).toBe('start')
    expect(sequenceStep({ key: 'g', at: 1000 }, 'd', 1500)).toBe('decisions')
    expect(sequenceStep({ key: 'g', at: 1000 }, 'H', 1500)).toBe('history')
  })
  it('ignores a late second key, an unknown one, and plain letters', () => {
    expect(sequenceStep({ key: 'g', at: 1000 }, 'd', 3000)).toBeUndefined()
    expect(sequenceStep({ key: 'g', at: 1000 }, 'z', 1200)).toBeUndefined()
    expect(sequenceStep(undefined, 'd', 1000)).toBeUndefined()
  })
})
