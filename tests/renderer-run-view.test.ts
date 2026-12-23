import { describe, expect, it } from 'vitest'
import type { RunSearchHit, RunSummary, StepRun } from '../src/shared/domain'
import { filterHits, isFiltered, NO_FILTERS } from '../src/renderer/src/features/history/historyFilters'
import { failureTitle, gateCanStop, taskTitle, waitingSteps } from '../src/renderer/src/features/runs/runView'

const step = (over: Partial<StepRun>): StepRun => ({ stepId: 'a', path: 'a', title: 'Build', kind: 'generate', status: 'succeeded', output: '', ...over }) as unknown as StepRun

describe('the run page', () => {
  it('takes the first line of a task as its title and says when there is more', () => {
    expect(taskTitle('\n## Add rate limiting\n\nEvery route.')).toEqual({ title: 'Add rate limiting', more: true })
    expect(taskTitle('One line')).toEqual({ title: 'One line', more: false })
    expect(taskTitle('  \n').more).toBe(false)
  })

  it('lists every waiting step with the question it asks', () => {
    const steps = [step({ path: 'a' }), step({ path: 'p/b', status: 'awaiting-approval' }), step({ path: 'p/c', status: 'awaiting-approval' })]
    const waiting = waitingSteps(steps, { 'p/b': 'condition' })
    expect(waiting.map((w) => w.step.path)).toEqual(['p/b', 'p/c'])
    expect(waiting[0]?.gate).toBe('condition')
  })

  it('knows which questions carry their own way to stop the run', () => {
    expect(gateCanStop('after')).toBe(true)
    expect(gateCanStop('condition')).toBe(false)
    expect(gateCanStop('command')).toBe(false)
  })

  it('names the step that failed, not the loop around it, and tells a stop from a failure', () => {
    const steps = [step({ kind: 'loop', title: 'Loop', status: 'failed' }), step({ title: 'Fix', status: 'failed' })]
    expect(failureTitle({ status: 'failed', stepRuns: steps })).toBe('“Fix” failed')
    expect(failureTitle({ status: 'cancelled', stepRuns: [] })).toBe('This run was stopped')
  })
})

describe('full-text hits under the History filters', () => {
  const hit = (over: Partial<RunSummary>): RunSearchHit =>
    ({ run: { id: 'r', factoryId: 'f1', projectId: 'p1', status: 'succeeded', ...over }, where: 'input', title: 'Task', snippet: '' }) as unknown as RunSearchHit
  const hits = [hit({ id: 'a' }), hit({ id: 'b', projectId: 'p2', factoryId: 'f2' }), hit({ id: 'c', archivedAt: 5 }), hit({ id: 'd', status: 'failed' })]
  const ids = (filters: Partial<typeof NO_FILTERS>): string[] => filterHits(hits, { ...NO_FILTERS, ...filters }, {}).map((h) => h.run.id)

  it('follow the project, factory, status and archived filters', () => {
    expect(ids({})).toEqual(['a', 'b', 'd'])
    expect(ids({ projectId: 'p1' })).toEqual(['a', 'd'])
    expect(ids({ factoryId: 'f2' })).toEqual(['b'])
    expect(ids({ status: 'failed' })).toEqual(['d'])
    expect(ids({ archived: 'only' })).toEqual(['c'])
    expect(ids({ archived: 'include' })).toHaveLength(4)
  })

  it('counts any narrowing as a filter', () => {
    expect(isFiltered(NO_FILTERS)).toBe(false)
    expect(isFiltered({ ...NO_FILTERS, archived: 'include' })).toBe(true)
  })
})
