import { describe, expect, it } from 'vitest'
import { describeEvaluation, formatDuration, orchestrationOf, sortTasks, taskActions, tasksByProject } from '../src/editions/autopilot/renderer/src/lib/work'
import type { StepRun } from '@shared/domain'
import type { TaskRow } from '@autopilot/shared/types'

const row = (taskId: string, phase: TaskRow['phase'], updatedAt = 1): TaskRow => ({ projectId: 'p1', taskId, title: taskId, phase, updatedAt })

describe('work view logic', () => {
  it('puts what needs a person first and what is done last', () => {
    expect(sortTasks([row('a', 'merged'), row('b', 'queued'), row('c', 'blocked'), row('d', 'waiting-review'), row('e', 'working')]).map((r) => r.taskId)).toEqual(['c', 'd', 'e', 'b', 'a'])
  })
  it('offers Stop while a task is in motion and Resume once it is paused or blocked, and nothing when it is done', () => {
    expect(taskActions({ phase: 'working' })).toEqual({ stop: true, resume: false })
    expect(taskActions({ phase: 'blocked' })).toEqual({ stop: false, resume: true })
    expect(taskActions({ phase: 'merged' })).toEqual({ stop: false, resume: false })
    expect(taskActions({ phase: 'queued' })).toEqual({ stop: false, resume: false })
  })
  it('groups tasks by project, in the order of the projects', () => {
    const groups = tasksByProject({
      projects: [
        { id: 'p2', name: 'B', path: '/b', enabled: true, source: 'linear', ready: true },
        { id: 'p1', name: 'A', path: '/a', enabled: true, source: 'linear', ready: true }
      ],
      tasks: [row('x', 'working'), { ...row('y', 'queued'), projectId: 'p2' }]
    })
    expect(groups.map((g) => [g.name, g.tasks.map((t) => t.taskId)])).toEqual([['B', ['y']], ['A', ['x']]])
  })
  it('says how many tasks fit and when the window resets', () => {
    expect(describeEvaluation(undefined)).toBe('Not looked at yet.')
    expect(describeEvaluation({ at: 0, remaining: 0.62, resetAt: 10_000_000 + 90 * 60_000, fits: 3, of: 5, started: [], deferred: [], notes: [] }, 10_000_000)).toBe('3 of 5 ready tasks fit · 62% of the window is left, it resets in 1 h 30 min')
    expect(describeEvaluation({ at: 0, remaining: null, fits: 0, of: 0, started: [], deferred: [], notes: [] })).toBe('nothing ready · No allowance window is reported')
    expect(formatDuration(30_000)).toBe('1 min')
  })
  it('draws the steps of a run, checks of a round beside it, and the root takes the worst status', () => {
    const step = (path: string, status: StepRun['status'], extra: Partial<StepRun> = {}): StepRun => ({ path, stepId: path, title: path, kind: 'generate', status, output: 'did it', startedAt: 1000, finishedAt: 5000, ...extra }) as StepRun
    const drawn = orchestrationOf({ id: 'r', startedAt: 0, stepRuns: [step('implement', 'succeeded'), step('verify#1/security', 'running', { finishedAt: undefined, iteration: 1 })] }, 'Fix the login', 10_000)
    expect(drawn.nodes.map((n) => [n.id, n.status])).toEqual([['task', 'running'], ['implement', 'done'], ['verify#1/security', 'running']])
    expect(drawn.nodes[2]?.name).toContain('round 1')
    expect(drawn.rows[1]).toMatchObject({ depth: 1, running: true, start: 1, duration: 9 })
    expect(orchestrationOf({ id: 'r', startedAt: 0, stepRuns: [step('a', 'failed')] }, 't').nodes[0]?.status).toBe('failed')
    expect(orchestrationOf({ id: 'r', startedAt: 0, stepRuns: [] }, 't').nodes[0]?.status).toBe('queued')
  })
})
