import { describe, expect, it } from 'vitest'
import { pendingDecisions } from '../src/renderer/src/lib/decisions'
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
