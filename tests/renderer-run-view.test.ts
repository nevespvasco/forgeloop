import { describe, expect, it } from 'vitest'
import type { RunSearchHit, RunSummary, StepRun } from '../src/shared/domain'
import { filterHits, groupByDay, isFiltered, NO_FILTERS } from '../src/renderer/src/features/history/historyFilters'
import type { TimelineNode } from '../src/renderer/src/lib/timeline'
import { failureTitle, followedStep, gateCanStop, stepLines, taskTitle, waitingSteps } from '../src/renderer/src/features/runs/runView'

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

  it('follows the step that runs, not the loop around it, then the failed one, then the last answer', () => {
    const loop = step({ path: 'l', kind: 'loop', status: 'running' })
    const done = step({ path: 'l#1/a' })
    expect(followedStep([loop, done, step({ path: 'l#1/b', status: 'running' })], 'running')).toBe('l#1/b')
    // Between two steps, or while one waits: the last answer stays.
    expect(followedStep([loop, done, step({ path: 'l#1/b', status: 'awaiting-approval' })], 'awaiting-approval')).toBe('l#1/a')
    expect(followedStep([done, step({ path: 'c', status: 'failed' })], 'failed')).toBe('c')
    expect(followedStep([step({ path: 'c', status: 'failed' }), done], 'succeeded')).toBe('l#1/a')
    expect(followedStep([step({ status: 'pending' })], 'running')).toBeUndefined()
  })

  it('lists loop rounds and parallel steps as indented lines, each round named once', () => {
    const node = (over: Partial<StepRun>, rest: Partial<TimelineNode> = {}): TimelineNode => ({ stepRun: step(over), children: [], iterations: [], ...rest })
    const lines = stepLines([
      node({ path: 'l', kind: 'loop' }, { iterations: [{ iteration: 1, nodes: [node({ path: 'l#1/a' }), node({ path: 'l#1/b' })] }, { iteration: 2, nodes: [node({ path: 'l#2/a' })] }] }),
      node({ path: 'p', kind: 'parallel' }, { children: [node({ path: 'p/x' })] })
    ])
    expect(lines.map((l) => [l.node.stepRun.path, l.depth, l.heading, l.topPath])).toEqual([
      ['l', 0, undefined, 'l'],
      ['l#1/a', 1, 'Round 1', 'l'],
      ['l#1/b', 1, undefined, 'l'],
      ['l#2/a', 1, 'Round 2', 'l'],
      ['p', 0, undefined, 'p'],
      ['p/x', 1, undefined, 'p']
    ])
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

describe('the History list', () => {
  it('puts runs under the day they started and leaves empty days out', () => {
    const now = new Date(2026, 4, 20, 9).getTime()
    const at = (day: number, hour: number): { startedAt: number } => ({ startedAt: new Date(2026, 4, day, hour).getTime() })
    const groups = groupByDay([at(20, 8), at(19, 23), at(15, 12), at(2, 12)], now)
    expect(groups.map((g) => [g.label, g.runs.length])).toEqual([['Today', 1], ['Yesterday', 1], ['Last 7 days', 1], ['Older', 1]])
    expect(groupByDay([at(20, 1)], now).map((g) => g.label)).toEqual(['Today'])
  })
})
