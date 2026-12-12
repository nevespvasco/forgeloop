import { describe, expect, it } from 'vitest'
import { describeEvaluation, DONE_SHOWN, formatDuration, inboxOf, MAX_HELPERS, neighbourTask, ORCH_CARD, ORCH_WIDTH, orchestrationOf, sortTasks, switcherGroups, taskActions, tasksByProject, type PlannedStep } from '../src/editions/autopilot/renderer/src/lib/work'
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
  it('lists only the open task\'s project in the switcher, grouped by phase in the Work order, and steps round it', () => {
    const tasks = [row('a', 'merged'), row('b', 'working', 5), row('c', 'blocked'), row('d', 'working', 9), { ...row('z', 'working'), projectId: 'p2' }]
    expect(switcherGroups(tasks, 'p1').map((g) => [g.label, g.tasks.map((t) => t.taskId)])).toEqual([['Blocked', ['c']], ['Working', ['d', 'b']], ['Merged', ['a']]])
    expect(neighbourTask(tasks, { projectId: 'p1', taskId: 'c' }, 1)?.taskId).toBe('d')
    expect(neighbourTask(tasks, { projectId: 'p1', taskId: 'a' }, 1)?.taskId).toBe('c')
    expect(neighbourTask(tasks, { projectId: 'p1', taskId: 'c' }, -1)?.taskId).toBe('a')
    expect(neighbourTask(tasks, { projectId: 'p1', taskId: 'gone' }, 1)?.taskId).toBe('c')
    expect(neighbourTask(tasks, { projectId: 'p2', taskId: 'z' }, 1)?.taskId).toBe('z')
    expect(neighbourTask([], { projectId: 'p1', taskId: 'a' }, 1)).toBeUndefined()
  })
  it('says how many tasks fit and when the window resets', () => {
    expect(describeEvaluation(undefined)).toBe('Not looked at yet.')
    expect(describeEvaluation({ at: 0, remaining: 0.62, resetAt: 10_000_000 + 90 * 60_000, fits: 3, of: 5, started: [], deferred: [], notes: [] }, 10_000_000)).toBe('3 of 5 ready tasks fit · 62% of the window is left, it resets in 1 h 30 min')
    expect(describeEvaluation({ at: 0, remaining: null, fits: 0, of: 0, started: [], deferred: [], notes: [] })).toBe('nothing ready · No allowance window is reported')
    expect(formatDuration(30_000)).toBe('1 min')
  })
  describe('the orchestration of one task', () => {
    const step = (path: string, status: StepRun['status'], extra: Partial<StepRun> = {}): StepRun => ({ path, stepId: path, title: path, kind: 'generate', status, output: 'did it', startedAt: 1000, finishedAt: 5000, ...extra }) as StepRun
    const spine: PlannedStep[] = [
      { id: 'classify', title: 'Choose the checks', kind: 'plan' },
      { id: 'implement', title: 'Implement the task', kind: 'generate' },
      { id: 'verify', title: 'Verify', kind: 'loop', steps: [{ id: 'baseline', title: 'Project checks', kind: 'command' }, { id: 'security', title: 'Security review', kind: 'review' }] },
      { id: 'pr', title: 'Open the pull request', kind: 'pull-request' }
    ]
    const task = (phase: TaskRow['phase'], extra: Partial<TaskRow> = {}): TaskRow => ({ ...row('ENG-1', phase), title: 'Fix the login', ...extra })

    it('draws every step of the factory from the start, queued until it runs, and overlays what ran', () => {
      const drawn = orchestrationOf({ run: { id: 'r', startedAt: 0, factory: { steps: spine }, stepRuns: [step('classify', 'succeeded'), step('implement', 'running', { finishedAt: undefined })] }, task: task('working') }, 10_000)
      const status = Object.fromEntries(drawn.nodes.map((n) => [n.id, n.status]))
      expect(status).toMatchObject({ task: 'running', classify: 'done', implement: 'running', verify: 'queued', 'verify#1/baseline': 'queued', 'verify#1/security': 'queued', pr: 'queued', ci: 'queued', merge: 'queued', approval: 'queued', writeback: 'queued' })
      expect(drawn.nodes.find((n) => n.id === 'implement')?.liveSeconds).toBe(9)
      expect(drawn.nodes.find((n) => n.id === 'classify')?.time).toBe('4s')
    })
    it('hangs five stages off the task side by side and stacks what each is made of under it, inside the design width', () => {
      const drawn = orchestrationOf({ run: { id: 'r', startedAt: 0, factory: { steps: spine }, stepRuns: [] }, task: task('working') }, 0)
      const stages = drawn.nodes.filter((n) => n.parent === 'task')
      expect(stages.map((n) => n.tag)).toEqual(['PLAN', 'IMPLEMENT', 'VERIFY', 'PULL REQUEST', 'MERGE'])
      expect(new Set(stages.map((n) => n.y)).size).toBe(1)
      expect(stages.every((n, i) => i === 0 || n.x > (stages[i - 1]?.x ?? 0) + ORCH_CARD.w)).toBe(true)
      for (const n of drawn.nodes) expect(n.x + ORCH_CARD.w).toBeLessThanOrEqual(ORCH_WIDTH)
      const verify = drawn.nodes.find((n) => n.id === 'verify')
      const checks = drawn.nodes.filter((n) => n.parent === 'verify')
      expect(checks.every((c) => c.x > (verify?.x ?? 0) && c.y > (verify?.y ?? 0))).toBe(true)
    })
    it('shows the latest round of the verify loop, and sums up what does not fit under a stage', () => {
      const many: PlannedStep[] = [{ id: 'verify', title: 'Verify', kind: 'loop', steps: Array.from({ length: 8 }, (_, i) => ({ id: `c${i}`, title: `Check ${i}`, kind: 'review' })) }]
      const drawn = orchestrationOf({ run: { id: 'r', startedAt: 0, factory: { steps: many }, stepRuns: [step('verify#1/c0', 'failed', { iteration: 1 }), step('verify#2/c0', 'running', { iteration: 2, finishedAt: undefined }), step('verify#2/c7', 'failed', { iteration: 2 })] }, task: task('working') }, 10_000)
      const under = drawn.nodes.filter((n) => n.parent === 'verify')
      expect(under).toHaveLength(MAX_HELPERS)
      expect(under[0]).toMatchObject({ id: 'verify#2/c0', status: 'running' })
      expect(under.at(-1)).toMatchObject({ name: '4 more', status: 'failed' })
      expect(drawn.nodes.find((n) => n.id === 'verify')?.name).toContain('round 2')
      expect(drawn.rows.find((r) => r.id === 'verify#2/c0')).toMatchObject({ depth: 1, running: true, start: 1, duration: 9 })
    })
    it('follows the task after its run: checks, fixes, the approval and the merge', () => {
      const pr = { pullRequest: { repo: 'a/b', number: 7 } }
      const status = (t: TaskRow) => Object.fromEntries(orchestrationOf({ task: t, integrationBranch: 'develop' }, 0).nodes.map((n) => [n.id, n.status]))
      expect(status(task('waiting-checks', { ...pr, fixAttempts: 1 }))).toMatchObject({ task: 'running', classify: 'done', pr: 'done', ci: 'running', fixes: 'running', merge: 'queued' })
      expect(status(task('waiting-review', pr))).toMatchObject({ task: 'needs', ci: 'done', approval: 'needs', merge: 'needs' })
      expect(status(task('merged', pr))).toMatchObject({ task: 'done', approval: 'done', merge: 'done', writeback: 'done' })
      expect(status(task('blocked', { ...pr, fixAttempts: 5, reason: 'Checks were still failing' }))).toMatchObject({ task: 'failed', ci: 'failed', fixes: 'failed' })
      expect(status(task('queued'))).toMatchObject({ task: 'queued', classify: 'queued', pr: 'queued', ci: 'queued' })
      expect(orchestrationOf({ task: task('merged', pr), integrationBranch: 'develop' }, 0).nodes.find((n) => n.id === 'merge')?.name).toBe('Merge into develop')
    })
  })

  it('maps each phase to an inbox status and keeps only the latest finished tasks', () => {
    const tasks = [
      row('a', 'queued'), row('b', 'working'), row('c', 'waiting-checks'), row('d', 'blocked'), row('e', 'waiting-review'), row('f', 'paused'),
      ...Array.from({ length: DONE_SHOWN + 2 }, (_, i) => row(`m${i}`, i % 2 ? 'merged' : 'promoted', 100 + i))
    ]
    const { items, hidden, queued } = inboxOf(tasks, 1_000_000)
    const by = (status: string): string[] => items.filter((i) => i.status === status).map((i) => i.id)
    expect(queued.map((t) => t.taskId)).toEqual(['a'])
    expect(by('running').sort()).toEqual(['b', 'c'])
    expect(by('waiting').sort()).toEqual(['d', 'e', 'f'])
    expect(by('done')).toHaveLength(DONE_SHOWN)
    expect(by('done')).toContain(`m${DONE_SHOWN + 1}`)
    expect(by('done')).not.toContain('m0')
    expect(hidden).toBe(2)
  })

  it('offers Resume only for a task that can be resumed', () => {
    const { items } = inboxOf([row('a', 'blocked'), row('b', 'working'), row('c', 'waiting-review')], 1_000_000)
    expect(items.find((i) => i.id === 'a')?.approval?.approveLabel).toBe('Resume')
    expect(items.find((i) => i.id === 'b')?.approval).toBeUndefined()
    expect(items.find((i) => i.id === 'c')?.approval).toBeUndefined()
  })
})
