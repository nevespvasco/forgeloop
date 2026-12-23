import { describe, expect, it } from 'vitest'
import { describeEvaluation, describeFailurePattern, diagramView, DONE_SHOWN, evaluationNotes, formatDuration, groupOf, httpsLink, isWorkFilter, countGroups, MAX_HELPERS, neighbourTask, ORCH_CARD, pageIsLive, ORCH_WIDTH, orchestrationOf, resumeLabel, resumeWords, shownId, sortTasks, statusOf, switcherGroups, takesMessage, taskActions, waitsByItself, workGroups, type PlannedStep } from '../src/editions/autopilot/renderer/src/lib/work'
import { startSteps, type StartFacts } from '../src/editions/autopilot/renderer/src/lib/start'
import { leavesProject } from '../src/editions/autopilot/renderer/src/lib/route'
import { decideMerge, type MergeInput } from '../src/editions/autopilot/shared/merge-gate'
import { defaultProjectConfig } from '../src/editions/autopilot/shared/types'
import type { Run, StepRun } from '@shared/domain'
import type { TaskRow } from '@autopilot/shared/types'

const row = (taskId: string, phase: TaskRow['phase'], updatedAt = 1): TaskRow => ({ projectId: 'p1', taskId, title: taskId, phase, updatedAt })

describe('work view logic', () => {
  it('keeps asking for the run while it is still winding down after a Stop', () => {
    expect(pageIsLive({ phase: 'working' }, undefined)).toBe(true)
    expect(pageIsLive({ phase: 'waiting-checks' }, { status: 'succeeded' })).toBe(true)
    // Stop paused the task at once, but the engine has not finished the run yet.
    expect(pageIsLive({ phase: 'paused' }, { status: 'running' })).toBe(true)
    expect(pageIsLive({ phase: 'paused' }, { status: 'awaiting-approval' })).toBe(true)
    expect(pageIsLive({ phase: 'paused' }, { status: 'cancelled' })).toBe(false)
    expect(pageIsLive({ phase: 'blocked' }, null)).toBe(false)
    expect(pageIsLive(undefined, undefined)).toBe(false)
  })
  it('puts what needs a person first and what is done last', () => {
    expect(sortTasks([row('a', 'merged'), row('b', 'queued'), row('c', 'blocked'), row('d', 'waiting-review'), row('e', 'working')]).map((r) => r.taskId)).toEqual(['c', 'd', 'e', 'b', 'a'])
  })
  it('offers Stop while a task is in motion and Resume once it is paused or blocked, and nothing when it is done', () => {
    expect(taskActions({ phase: 'working' })).toEqual({ stop: true, resume: false })
    expect(taskActions({ phase: 'blocked' })).toEqual({ stop: false, resume: true })
    expect(taskActions({ phase: 'merged' })).toEqual({ stop: false, resume: false })
    expect(taskActions({ phase: 'queued' })).toEqual({ stop: false, resume: false })
  })
  it('says on the Resume button where the task goes on, or that it starts again (ADR-0113)', () => {
    const done = (path: string, status: 'succeeded' | 'failed' = 'succeeded') => ({ path, stepId: path.split('/').pop() as string, title: path, kind: 'custom' as const, status, output: '' })
    const loop = { id: 'verify', title: 'Verify', kind: 'loop', maxIterations: 4, steps: [{ id: 'base', title: 'base', kind: 'custom' }] }
    const run = (status: 'failed' | 'cancelled' | 'succeeded', stepRuns: ReturnType<typeof done>[]) => ({ status, factory: { steps: [{ id: 'implement', title: 'Implement', kind: 'generate' }, loop] }, stepRuns }) as never
    const rounds = [1, 2, 3, 4].map((n) => done(`verify#${n}/base`))
    expect(resumeLabel({}, run('failed', [done('implement'), done('verify', 'failed'), ...rounds]))).toBe('Continue from Verify, round 5')
    expect(resumeLabel({}, run('cancelled', []))).toBe('Continue from Implement')
    expect(resumeLabel({}, run('failed', [done('implement')]))).toBe('Continue from Verify')
    // Without a run to go on with, or without its worktree, the task starts from the queue; with a pull request its checks are read again.
    expect(resumeLabel({}, null)).toBe('Start again')
    expect(resumeLabel({ worktreeRemoved: true }, run('failed', []))).toBe('Start again')
    expect(resumeLabel({}, run('succeeded', []))).toBe('Start again')
    expect(resumeLabel({ pullRequest: { repo: 'a/b', number: 1 } }, run('failed', []))).toBe('Check again')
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
  it('offers to write to a task only where the message can reach it', () => {
    expect(takesMessage(row('a', 'working'))).toBe(true)
    // A stopped task keeps the message for its next run, whatever happened to the last one (ADR-0129).
    expect(takesMessage(row('a', 'paused'))).toBe(true)
    expect(takesMessage(row('a', 'blocked'))).toBe(true)
    expect(takesMessage({ ...row('a', 'paused'), worktreeRemoved: true })).toBe(true)
    expect(takesMessage({ ...row('a', 'blocked'), pullRequest: { repo: 'a/b', number: 1 } })).toBe(true)
    // A pull request without its worktree always refuses, and the other phases are not written to.
    expect(takesMessage({ ...row('a', 'blocked'), pullRequest: { repo: 'a/b', number: 1 }, worktreeRemoved: true })).toBe(false)
    expect(takesMessage(row('a', 'waiting-review'))).toBe(false)
    expect(takesMessage(row('a', 'waiting-prerequisite'))).toBe(false)
  })
  it('says that checking again may start fixes, and how many', () => {
    expect(resumeWords('Check again', 5).hint).toBe('Looks at the pull request and its checks again. If they still fail, it may try up to 5 more fixes.')
    expect(resumeWords('Check again', 1).hint).toContain('up to 1 more fix.')
    expect(resumeWords('Check again').hint).toContain('as the project allows')
  })
  it('opens the diagram whole where it fits, and on the stage that matters where it does not', () => {
    const at = (id: string, x: number, status: 'done' | 'failed' | 'running' | 'queued') => ({ id, parent: 'task', x, y: 100, status })
    const nodes = [at('plan', 0, 'done'), at('verify', 440, 'failed'), at('merge', 900, 'queued')]
    expect(diagramView(nodes, ORCH_WIDTH + 100)).toMatchObject({ zoom: 70, pan: { x: 0, y: 0 } })
    const narrow = diagramView(nodes, 580)
    expect(narrow.zoom).toBeGreaterThan(70)
    // Moved so the failed stage is in the middle, and never past an edge of the drawing.
    expect(narrow.pan.x).toBe(Math.round(-(440 + ORCH_CARD.w / 2 - ORCH_WIDTH / 2) * 1.6))
    const reach = (ORCH_WIDTH / 2) * 0.6
    expect(diagramView([at('merge', 1100, 'running')], 580).pan.x).toBe(-Math.round(reach))
    expect(diagramView([], 580).pan.x).toBe(0)
  })
  it('says how many tasks fit and when the window resets', () => {
    expect(describeEvaluation(undefined)).toBe('Not looked for tasks yet.')
    const now = 10_000_000
    expect(describeEvaluation({ at: now, remaining: 0.62, resetAt: now + 90 * 60_000, fits: 3, of: 5, started: [], deferred: [], notes: [] }, now)).toMatch(/: 3 of 5 ready tasks fit, 38% of your allowance is used, resets in 1 h 30 min\.$/)
    expect(describeEvaluation({ at: now, remaining: null, fits: 1, of: 1, started: [], deferred: [], notes: [] }, now)).toMatch(/: 1 of 1 ready task fits, your provider reports no allowance limit\.$/)
    expect(describeEvaluation({ at: now, remaining: null, fits: 0, of: 0, started: [], deferred: [], notes: [] }, now)).toMatch(/: none are ready\.$/)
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

    it('draws a reviewer that found something as failed, with what it found, though its step ended well', () => {
      const judged: PlannedStep[] = spine.map((s) => (s.id === 'verify' ? { ...s, steps: s.steps?.map((c) => (c.id === 'security' ? { ...c, verifies: 'security' } : c)) } : s))
      const run = { id: 'r', startedAt: 0, factory: { steps: judged }, stepRuns: [step('verify#1/security', 'succeeded', { kind: 'review', iteration: 1 }), step('verify#2/security', 'succeeded', { kind: 'review', iteration: 2 })] }
      const verdict = (round: number, verdict: 'pass' | 'fail') => ({ path: 'verify', round, results: [{ category: 'security', verdict, findings: verdict === 'fail' ? ['The token is logged'] : [] }] })
      const card = (rounds: ReturnType<typeof verdict>[]) => orchestrationOf({ run, task: task('working'), rounds }, 10_000).nodes.find((n) => n.name === 'Security review')
      expect(card([verdict(1, 'pass'), verdict(2, 'fail')])).toMatchObject({ status: 'failed', task: 'The token is logged' })
      // Only the round that is drawn counts.
      expect(card([verdict(1, 'fail'), verdict(2, 'pass')])?.status).toBe('done')
    })
    it('shows the pull request as failed when its checks are what blocked the task, so the drawing opens there', () => {
      const nodes = orchestrationOf({ run: { id: 'r', startedAt: 0, factory: { steps: spine }, stepRuns: [step('pr', 'succeeded')] }, task: task('blocked', { pullRequest: { repo: 'a/b', number: 1 }, fixAttempts: 5, reason: 'Checks still fail' }) }, 10_000).nodes
      expect(nodes.find((n) => n.id === 'ci')?.status).toBe('failed')
      expect(nodes.find((n) => n.id === 'pr')?.status).toBe('failed')
    })
    it('never draws a check as done when its command failed, and says that an approval is not enough on a task held for a person', () => {
      const failed = orchestrationOf({ run: { id: 'r', startedAt: 0, factory: { steps: spine }, stepRuns: [step('verify', 'running', { kind: 'loop' }), step('verify#1/baseline', 'succeeded', { kind: 'command', exitCode: 1, iteration: 1 })] }, task: task('working') }, 10_000)
      expect(failed.nodes.find((n) => n.name === 'Project checks')).toMatchObject({ status: 'failed', task: 'Did not pass' })
      const held = orchestrationOf({ task: task('waiting-review', { needsPerson: ['review'], pullRequest: { repo: 'a/b', number: 1 } }), integrationBranch: 'develop' }, 0).nodes
      expect(held.some((n) => n.id === 'approval')).toBe(false)
      expect(held.find((n) => n.id === 'merge')?.task).toBe('You merge it on GitHub: an approval is not enough')
    })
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
    it('draws the loop that builds a large task\'s slices as the implementing, and the other loop as the verifying (ADR-0117)', () => {
      const sliced: PlannedStep[] = [
        { id: 'classify', title: 'Choose the checks', kind: 'plan' },
        { id: 'slices', title: 'Cut the task into slices', kind: 'plan' },
        { id: 'build', title: 'Build slice by slice', kind: 'loop', steps: [{ id: 'slice', title: 'Build the next slice', kind: 'generate' }, { id: 'slice-check', title: 'Project checks for this slice', kind: 'command' }] },
        { id: 'verify', title: 'Verify', kind: 'loop', steps: [{ id: 'baseline', title: 'Project checks', kind: 'command' }, { id: 'security', title: 'Security review', kind: 'review' }] },
        { id: 'pr', title: 'Open the pull request', kind: 'pull-request' }
      ]
      const drawn = orchestrationOf({ run: { id: 'r', startedAt: 0, factory: { steps: sliced }, stepRuns: [] }, task: task('working') }, 0)
      const stages = drawn.nodes.filter((n) => n.parent === 'task')
      expect(stages.map((n) => [n.tag, n.id])).toEqual([['PLAN', 'classify'], ['IMPLEMENT', 'build'], ['VERIFY', 'verify'], ['PULL REQUEST', 'pr'], ['MERGE', 'merge']])
      expect(drawn.nodes.filter((n) => n.parent === 'verify').map((n) => n.id)).toEqual(['verify#1/baseline', 'verify#1/security'])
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
    it('gives each card what its steps used, earlier rounds included, so the Tokens & cost tab adds up to the run', () => {
      const usage = (input: number, output: number, costUsd: number, cacheReadTokens?: number) => ({ inputTokens: input, outputTokens: output, costUsd, ...(cacheReadTokens ? { cacheReadTokens } : {}) })
      const withReaders: PlannedStep[] = [spine[0]!, { id: 'read', title: 'Read', kind: 'parallel', steps: [{ id: 'a', title: 'A', kind: 'plan' }, { id: 'b', title: 'B', kind: 'plan' }] }, ...spine.slice(1)]
      const stepRuns = [
        step('classify', 'succeeded', { usage: usage(100, 10, 0.01, 40) }),
        // The group's record repeats its children's usage: it must not count twice.
        step('read', 'succeeded', { kind: 'parallel', usage: usage(300, 30, 0.03) }),
        step('read/a', 'succeeded', { usage: usage(100, 10, 0.01) }),
        step('read/b', 'succeeded', { usage: usage(200, 20, 0.02) }),
        step('implement', 'succeeded', { usage: usage(1000, 500, 0.5) }),
        step('verify#1/security', 'succeeded', { iteration: 1, usage: usage(400, 40, 0.04) }),
        step('verify#2/security', 'succeeded', { iteration: 2, usage: usage(600, 60, 0.06) })
      ]
      const drawn = orchestrationOf({ run: { id: 'r', startedAt: 0, finishedAt: 5000, factory: { steps: withReaders }, stepRuns }, task: task('blocked') }, 10_000)
      const of = (id: string) => drawn.nodes.find((n) => n.id === id)?.usage
      expect(of('classify')).toEqual({ input: 100, output: 10, cached: 40, cost: 0.01, seconds: 4 })
      expect(of('read/b')).toMatchObject({ input: 200, cost: 0.02 })
      // Round 1 is not drawn: the verify card carries it, and round 2 stays on its own card.
      expect(of('verify')).toMatchObject({ input: 400, cost: 0.04 })
      expect(of('verify#2/security')).toMatchObject({ input: 600, cost: 0.06 })
      expect(of('pr')).toBeUndefined()
      const cost = drawn.nodes.reduce((sum, n) => sum + (n.usage?.cost ?? 0), 0)
      expect(cost).toBeCloseTo(0.01 + 0.03 + 0.5 + 0.04 + 0.06)
      expect(drawn.totals.cost).toBeCloseTo(cost)
      expect(drawn.totals.tokens).toBe(110 + 330 + 1500 + 440 + 660)
    })
    it('stops the clock when the run ended, so a task blocked yesterday does not show a day-long run', () => {
      const day = 24 * 3600_000
      const ended = orchestrationOf({ run: { id: 'r', startedAt: 0, status: 'failed', factory: { steps: spine }, stepRuns: [step('classify', 'succeeded'), step('implement', 'failed')] }, task: task('blocked') }, day)
      expect(ended.runSeconds).toBe(5)
      expect(ended.rows.find((r) => r.id === 'implement')?.duration).toBe(4)
      expect(orchestrationOf({ run: { id: 'r', startedAt: 0, finishedAt: 7000, factory: { steps: spine }, stepRuns: [] }, task: task('blocked') }, day).runSeconds).toBe(7)
      // An older record without a status has ended once none of its steps is open.
      expect(orchestrationOf({ run: { id: 'r', startedAt: 0, factory: { steps: spine }, stepRuns: [step('classify', 'succeeded')] }, task: task('blocked') }, day).runSeconds).toBe(5)
      expect(orchestrationOf({ run: { id: 'r', startedAt: 0, status: 'running', factory: { steps: spine }, stepRuns: [step('classify', 'succeeded')] }, task: task('working') }, 60_000).runSeconds).toBe(60)
    })
    it('lists what happened on the drawn cards: starts, ends, new rounds and failures', () => {
      const stepRuns = [
        step('classify', 'succeeded', { startedAt: 1000, finishedAt: 2000, model: 'm1' }),
        step('verify#1/security', 'succeeded', { iteration: 1, startedAt: 3000, finishedAt: 4000 }),
        step('verify#2/baseline', 'skipped', { iteration: 2, startedAt: 5000, finishedAt: 5000, skipReason: 'Waits for the task coverage' }),
        step('verify#2/security', 'failed', { iteration: 2, startedAt: 6000, finishedAt: 8000, error: 'Still failing\nafter two rounds' })
      ]
      const drawn = orchestrationOf({ run: { id: 'r', startedAt: 0, status: 'failed', factory: { steps: spine }, stepRuns }, task: task('blocked') }, 99_000)
      const ids = new Set(drawn.nodes.map((n) => n.id))
      expect(drawn.events.every((e) => ids.has(e.nodeId))).toBe(true)
      expect(drawn.events.find((e) => e.id === 'classify:start')).toMatchObject({ at: 1, nodeId: 'classify', kind: 'info', text: 'Started on m1' })
      expect(drawn.events.find((e) => e.id === 'classify:end')?.text).toBe('Finished in 1s')
      // Round 1 is no longer drawn: its events land on the verify card and name their step.
      expect(drawn.events.find((e) => e.id === 'verify#1/security:end')).toMatchObject({ nodeId: 'verify', text: 'verify#1/security · round 1 finished in 1s' })
      expect(drawn.events.filter((e) => e.kind === 'retry')).toEqual([{ id: 'verify#2/baseline:round', at: 5, nodeId: 'verify#2/baseline', kind: 'retry', text: 'Verify: round 2 started' }])
      expect(drawn.events.find((e) => e.id === 'verify#2/baseline:end')?.text).toBe('Round 2 skipped: Waits for the task coverage')
      expect(drawn.events.find((e) => e.id === 'verify#2/security:end')).toMatchObject({ kind: 'error', at: 8, text: 'Round 2 failed: Still failing after two rounds' })
      expect(drawn.events.every((e) => e.at <= drawn.runSeconds)).toBe(true)
      expect(orchestrationOf({ task: task('queued') }, 0).events).toEqual([])
    })
  })

  it('puts every phase in the group of who moves next, and shows only the latest finished tasks', () => {
    const tasks = [
      row('a', 'queued'), row('b', 'working'), row('c', 'waiting-checks'), row('d', 'blocked'), row('e', 'waiting-review'), row('f', 'paused'), row('g', 'waiting-prerequisite'),
      ...Array.from({ length: DONE_SHOWN + 2 }, (_, i) => row(`m${i}`, i % 2 ? 'merged' : 'promoted', 100 + i))
    ]
    const { groups, hidden } = workGroups(tasks)
    expect(groups['needs-you'].map((t) => t.taskId).sort()).toEqual(['d', 'e', 'f'])
    expect(groups.working.map((t) => t.taskId).sort()).toEqual(['b', 'c'])
    expect(groups.waiting.map((t) => t.taskId).sort()).toEqual(['a', 'g'])
    expect(groups.done).toHaveLength(DONE_SHOWN)
    expect(groups.done[0]?.taskId).toBe(`m${DONE_SHOWN + 1}`)
    expect(hidden).toBe(2)
    expect(countGroups(tasks)).toEqual({ 'needs-you': 3, working: 2, waiting: 2, done: DONE_SHOWN + 2 })
  })

  it('never offers a link that is not https', () => {
    expect(httpsLink('https://github.com/a/b/pull/1')).toBe('https://github.com/a/b/pull/1')
    expect(httpsLink('javascript:alert(1)')).toBeUndefined()
    expect(httpsLink(undefined)).toBeUndefined()
  })

  it('hides ids that are only a page or a note, and says what a fix run is doing', () => {
    expect(shownId('ENG-12')).toBe('ENG-12')
    expect(shownId('NOTION-1a2b3c4d')).toBeUndefined()
    expect(statusOf({ phase: 'waiting-checks' }).label).toBe('Waiting for checks')
    expect(statusOf({ phase: 'waiting-checks', fixFinished: false, fixKind: 'checks' }).label).toBe('Fixing checks')
    expect(statusOf({ phase: 'waiting-review', needsPerson: ['review'] }).label).toBe('Yours to merge')
  })

  it('shows only the notes somebody has to know, with the name of the project', () => {
    const evaluation = { at: 0, remaining: null, fits: 0, of: 0, started: [], deferred: [], notes: ['p1: 2 ready tasks wait for a free slot (the limit is 3 at a time).', 'Autonomy is paused, so nothing was started.', 'The allowance window is unknown, so only the limit of active tasks holds the work back.', 'p1: the source could not be read', 'other: x'] }
    expect(evaluationNotes(evaluation, [{ id: 'p1', name: 'web-app' }], false)).toEqual(['web-app: the source could not be read', 'other: x'])
    expect(evaluationNotes(undefined, [], false)).toEqual([])
  })
  it('says that the allowance holds the work back only when it holds all of it', () => {
    const full = { projectId: 'p1', taskId: 'A-1', reason: 'does-not-fit' as const }
    const evaluation = { at: 0, remaining: 0.1, resetAt: 3_600_000, fits: 0, of: 1, started: [], deferred: [full], notes: [] }
    expect(evaluationNotes(evaluation, [], false, 0)).toEqual(['1 ready task waits for room in your allowance. It resets in 1 h.'])
    expect(evaluationNotes(evaluation, [], true, 0)).toEqual([])
    expect(evaluationNotes({ ...evaluation, deferred: [full, { ...full, taskId: 'A-2', reason: 'no-slot' as const }] }, [], false, 0)).toEqual([])
  })
  it('takes only a known group as the kept filter', () => {
    expect(['all', 'needs-you', 'done'].every(isWorkFilter)).toBe(true)
    expect([null, '', 'x'].some(isWorkFilter)).toBe(false)
  })
})

describe('whether a review wait is the app\'s or a person\'s, against the real merge gate', () => {
  // The record of the checks has its own tests: here it is not asked for, so each case shows one reason.
  const config = { ...defaultProjectConfig(), requireEvidence: false }
  const good: MergeInput = { baseBranch: 'develop', draft: false, checks: 'success', humanApproved: true, changesRequested: false, mergeable: 'clean', threads: [], comments: [] }
  const reason = (over: Partial<MergeInput>): string => {
    const d = decideMerge({ ...good, ...over }, config)
    expect(d.allowed).toBe(false)
    return d.reasons.join(' ')
  }
  it('waits by itself for checks, for GitHub and for an older pull request on the same files', () => {
    expect(waitsByItself(reason({ checks: 'pending' }))).toBe(true)
    expect(waitsByItself(reason({ mergeable: 'unknown' }))).toBe(true)
    expect(waitsByItself(reason({ waitsFor: [{ task: 'ENG-1', files: ['src/a.ts', 'src/b.ts'] }] }))).toBe(true)
    expect(waitsByItself('Checking the pull request before it merges.')).toBe(true)
  })
  it('needs a person as soon as one sentence does, and for anything it does not know', () => {
    expect(waitsByItself(reason({ humanApproved: false }))).toBe(false)
    expect(waitsByItself(reason({ humanApproved: false, checks: 'pending' }))).toBe(false)
    expect(waitsByItself(reason({ changesRequested: true }))).toBe(false)
    expect(waitsByItself(decideMerge(good, defaultProjectConfig()).reasons.join(' '))).toBe(false)
    expect(waitsByItself('Some new sentence.')).toBe(false)
    expect(waitsByItself(undefined)).toBe(false)
    expect(groupOf({ phase: 'waiting-review', reason: 'Checks are still running.', needsPerson: ['review'] })).toBe('needs-you')
  })
  it('a pull request on top of another branch waits for that branch, whoever has to approve later', () => {
    const stacked = 'Waiting for autopilot/ENG-1 to land on develop: the pull request targets it until then. '
    expect(waitsByItself(stacked + reason({ baseBranch: 'autopilot/ENG-1', humanApproved: false }))).toBe(true)
    expect(waitsByItself(stacked + reason({ baseBranch: 'autopilot/ENG-1', changesRequested: true }))).toBe(false)
  })
})

describe('getting started, and leaving a project', () => {
  const facts = (over: Partial<StartFacts> = {}): StartFacts => ({ checks: [], statuses: [], settings: { integrations: { github: { ci: { watch: false, autoFix: false } }, obsidian: { enabled: false, vaults: [] } } } as never, projects: [], ...over })
  const done = (f: StartFacts): string[] => startSteps(f).filter((s) => s.done).map((s) => s.id)
  it('has nothing done on a new installation, and ticks each thing as it is there', () => {
    expect(done(facts())).toEqual([])
    expect(done(facts({ checks: [{ id: 'providers', status: 'fail' }, { id: 'cli:claude-cli', status: 'warn' }] }))).toEqual([])
    expect(done(facts({ checks: [{ id: 'providers', status: 'ok' }], projects: [{ id: 'p', enabled: false, ready: true }] }))).toEqual(['provider', 'project', 'setup'])
    // GitHub alone is not enough: a project cannot be switched on until its checks are followed and fixed.
    expect(done(facts({ statuses: [{ kind: 'github', enabled: true, configured: true }] }))).toEqual([])
  })
  it('asks before a project is left, not when only its tab changes', () => {
    expect(leavesProject({ view: 'projects', projectId: 'a' }, { view: 'projects', projectId: 'a', tab: 'limits' })).toBe(false)
    expect(leavesProject({ view: 'projects', projectId: 'a' }, { view: 'projects' })).toBe(true)
    expect(leavesProject({ view: 'projects', projectId: 'a' }, { view: 'work' })).toBe(true)
    // Without a name it is the first project that is open, and it can have unsaved changes too.
    expect(leavesProject({ view: 'projects' }, { view: 'work' })).toBe(true)
    expect(leavesProject({ view: 'usage' }, { view: 'work' })).toBe(false)
  })
})

describe('repeated failures on the Work screen (ADR-0124)', () => {
  it('says what failed and where', () => {
    expect(describeFailurePattern({ signature: 's', kind: 'verification-failed', stepTitle: 'Code review', runs: ['a', 'b', 'c'], message: 'Verification did not pass: still failing.', lastAt: 1, resolved: false })).toEqual({
      title: 'Verification did not pass at "Code review"',
      detail: 'Verification did not pass: still failing.'
    })
  })
  it('leaves the step out when there is none, and caps a long message', () => {
    const { title, detail } = describeFailurePattern({ signature: 's', kind: 'step-failed', runs: ['a', 'b', 'c'], message: 'x'.repeat(500), lastAt: 1, resolved: false })
    expect(title).toBe('A step failed')
    expect(detail.length).toBeLessThanOrEqual(200)
  })
})
