import { describe, expect, it } from 'vitest'
import { localMidnight, taskRequestId, usageHistory, type UsageRun } from '@autopilot/shared/usage'
import { changeOf, usageView, windowLine } from '../src/editions/autopilot/renderer/src/lib/usage'
import { mockWorld } from '../src/editions/autopilot/renderer/src/mock-data'
import type { TaskRow } from '@autopilot/shared/types'

const NOW = new Date(2026, 11, 12, 15, 30).getTime()
const day = (back: number, hour = 10): number => new Date(2026, 11, 12 - back, hour).getTime()
const run = (id: string, at: number, costUsd: number, extra: Partial<UsageRun> = {}): UsageRun => ({ id, startedAt: at, usage: { inputTokens: 1000, outputTokens: 500, costUsd }, trigger: 'autopilot', ...extra })

const rows: Pick<TaskRow, 'projectId' | 'taskId' | 'title' | 'runId' | 'fixRunId' | 'pullRequest'>[] = [
  { projectId: 'p1', taskId: 'ENG-1', title: 'One', runId: 'r-now', pullRequest: { repo: 'acme/api', number: 7 } },
  { projectId: 'p2', taskId: 'OPS-1', title: 'Two' }
]
const projects = [{ id: 'p1', name: 'api' }, { id: 'p2', name: 'ops' }]

describe('the request id of a task run', () => {
  it('is the same for the first attempt as it always was, differs for a new attempt and always fits', () => {
    expect(taskRequestId('p1', 'ENG-1')).toBe('autopilot-p1-ENG-1')
    expect(taskRequestId('p1', 'ENG-1', 0)).toBe('autopilot-p1-ENG-1')
    expect(taskRequestId('p1', 'ENG-1', 2)).toBe('autopilot-p1-ENG-1-a2')
    const long = taskRequestId('p1', 'x'.repeat(200), 12)
    expect(long).toHaveLength(100)
    expect(long.endsWith('-a12')).toBe(true)
    expect(long).toMatch(/^[\w.:#/@-]{1,100}$/)
  })
})

describe('the usage history', () => {
  it('counts each run on its local day, splits task runs from fixes and finds the task of each run', () => {
    const h = usageHistory({
      now: NOW,
      days: 7,
      projects,
      rows,
      runs: [
        run('r-now', day(0), 1),
        run('r-old', day(2), 2, { requestId: taskRequestId('p1', 'ENG-1'), projectId: 'p1' }),
        run('fix', day(1), 0.5, { trigger: 'ci', origin: { ref: { source: 'github', kind: 'pr', repo: 'acme/api', number: 7 }, title: 'x', url: 'u' } }),
        run('ops', day(1, 23), 3, { requestId: taskRequestId('p2', 'OPS-1'), projectId: 'p2' }),
        run('too-old', day(9), 100, { projectId: 'p1' }),
        run('later', NOW + 86_400_000, 100, { projectId: 'p1' })
      ]
    })
    expect(h.days).toHaveLength(7)
    expect(h.days.at(-1)).toBe(localMidnight(NOW))
    expect(h.all.costUsd).toEqual([0, 0, 0, 0, 2, 3.5, 1])
    expect(h.fixes.costUsd).toEqual([0, 0, 0, 0, 0, 0.5, 0])
    expect(h.tasks.runs.reduce((a, b) => a + b, 0)).toBe(3)
    expect(h.all.tokens.at(-1)).toBe(1500)
    expect(h.projects.map((p) => [p.name, p.costUsd.reduce((a, b) => a + b, 0)])).toEqual([['api', 3.5], ['ops', 3]])
    const eng = h.topTasks.find((t) => t.taskId === 'ENG-1')
    expect(eng?.fixCostUsd).toBe(0.5)
    expect(eng?.runs.reduce((a, b) => a + b, 0)).toBe(3)
  })

  it('counts the fix runs the services start, which have the same trigger as the task runs and come from the pull request', () => {
    const pull: UsageRun['origin'] = { ref: { source: 'github', kind: 'pr', repo: 'acme/api', number: 7 }, title: 'One', url: 'https://github.com/acme/api/pull/7' }
    const h = usageHistory({
      now: NOW,
      days: 3,
      projects,
      // The row only names the newest fix run: the ones before are found by their pull request.
      rows: rows.map((r) => (r.taskId === 'ENG-1' ? { ...r, fixRunId: 'fix-review' } : r)),
      runs: [
        run('r-now', day(2), 4, { projectId: 'p1', requestId: taskRequestId('p1', 'ENG-1'), origin: { ref: { source: 'linear', id: 'ENG-1' }, title: 'One', url: 'https://linear.app/acme/issue/ENG-1' } }),
        run('fix-checks', day(1), 0.5, { projectId: 'p1', requestId: `ci-fix:acme/api#7:${'a'.repeat(40)}`, origin: pull }),
        run('fix-review', day(0), 0.25, { projectId: 'p1', origin: pull }),
        // Of a task that is no longer on the board: still a fix, of no task.
        run('fix-gone', day(0), 1, { projectId: 'p2', origin: { ref: { source: 'github', kind: 'pr', repo: 'acme/ops', number: 3 }, title: 'x', url: 'u' } })
      ]
    })
    expect(h.tasks.costUsd).toEqual([4, 0, 0])
    expect(h.fixes.costUsd).toEqual([0, 0.5, 1.25])
    expect(h.fixes.runs).toEqual([0, 1, 2])
    expect(h.topTasks).toHaveLength(1)
    expect(h.topTasks[0]).toMatchObject({ taskId: 'ENG-1', fixCostUsd: 0.75, costUsd: [4, 0.5, 0.25] })
  })

  it('ignores usage that is not a finite positive number and keeps a run of a removed project under that name', () => {
    const h = usageHistory({ now: NOW, days: 3, projects, rows: [], runs: [run('bad', day(0), Number.NaN, { projectId: 'gone', usage: { inputTokens: -5, outputTokens: Number.POSITIVE_INFINITY, costUsd: Number.NaN } })] })
    expect(h.all.costUsd).toEqual([0, 0, 0])
    expect(h.all.tokens).toEqual([0, 0, 0])
    expect(h.all.runs).toEqual([0, 0, 1])
    expect(h.projects[0]?.name).toBe('Removed project')
  })
})

describe('the usage of the preview data', () => {
  it('has runs shaped like the real ones, so its fixes are told apart the same way', () => {
    const world = mockWorld(NOW)
    expect(new Set(world.summaries.map((r) => r.trigger))).toEqual(new Set(['autopilot']))
    const h = usageHistory({ now: NOW, projects: world.projects, rows: world.tasks, runs: world.summaries })
    const total = (values: number[]): number => values.reduce((a, b) => a + b, 0)
    expect(total(h.fixes.runs)).toBeGreaterThan(0)
    expect(total(h.tasks.runs)).toBeGreaterThan(total(h.fixes.runs))
    // The older runs belong to no task on the board: only a task that had fixes has a cost for them.
    const fixed = new Set(world.tasks.filter((t) => (t.fixAttempts ?? 0) > 0).map((t) => t.taskId))
    expect(h.topTasks.some((t) => t.fixCostUsd > 0)).toBe(true)
    expect(h.topTasks.filter((t) => t.fixCostUsd > 0).every((t) => fixed.has(t.taskId))).toBe(true)
  })
})

describe('the usage screen', () => {
  const history = usageHistory({
    now: NOW,
    projects: [...projects, { id: 'p3', name: 'c' }, { id: 'p4', name: 'd' }, { id: 'p5', name: 'e' }, { id: 'p6', name: 'f' }],
    rows,
    runs: [
      ...Array.from({ length: 14 }, (_, i) => run(`a${i}`, day(i), i < 7 ? 2 : 1, { projectId: 'p1' })),
      run('fix', day(0, 9), 1, { trigger: 'ci', projectId: 'p1' }),
      ...['p2', 'p3', 'p4', 'p5', 'p6'].map((p, i) => run(`x${p}`, day(1), 0.1 * (5 - i), { projectId: p }))
    ]
  })
  const view = usageView(history)

  it('says what was spent today and in the last seven days, against the week before, and what went to fixes', () => {
    expect(view.measure).toBe('usd')
    expect(view.summary[0]).toBe('Today $3.00.')
    expect(view.summary[1]).toMatch(/^Last 7 days \$16\.50 and \d+k tokens, \d+% more than the 7 before\.$/)
    expect(view.summary[2]).toBe('6% of it went to fix runs after a pull request was opened.')
  })

  it('offers 7, 14 and 30 days, with the period before only where it fits, in dollars and cents', () => {
    expect(view.ranges.map((r) => r.id)).toEqual(['7d', '14d', '30d'])
    expect(view.ranges[0]?.points).toHaveLength(7)
    expect(view.ranges[0]?.points[0]?.previous).toBe(1)
    expect(view.ranges[2]?.points[0]?.previous).toBeUndefined()
    expect(view.ranges[0]?.total).toBe('$16.50')
  })

  it('gives the four projects that spent most a column and the rest one together, per day of the last week', () => {
    expect(view.dayColumns).toEqual(['api', 'ops', 'c', 'd', '2 more'])
    expect(view.days).toHaveLength(7)
    expect(view.days.every((r) => r.values.length === 5)).toBe(true)
    expect(view.days[5]?.values[4]).toBeCloseTo(0.3)
    // Rounded to cents: the sum of the day never shows a float's tail.
    expect(view.days.every((r) => r.total === Math.round(r.total * 100) / 100)).toBe(true)
  })

  it('shows how much of a task went to fixing its checks', () => {
    expect(view.empty).toBe(false)
    expect(usageView(usageHistory({ now: NOW, projects, rows, runs: [] })).empty).toBe(true)
  })

  it('compares in whole percent, and not at all with nothing', () => {
    expect(changeOf(2, 1)).toBe(100)
    expect(changeOf(1, 2)).toBe(-50)
    expect(changeOf(1, 0)).toBeUndefined()
  })

  it('counts tokens when no model has a price, instead of showing zero dollars', () => {
    const free = usageView(usageHistory({ now: NOW, projects, rows, runs: [run('r', day(0), 0, { projectId: 'p1' })] }))
    expect(free.measure).toBe('tokens')
    expect(free.summary[0]).toBe('Today 2k tokens.')
    expect(free.ranges[0]?.points.at(-1)?.value).toBe(1500)
  })
})

describe('an allowance window in words', () => {
  const now = NOW
  const inOneHour = new Date(now + 3_600_000).toISOString()
  it('says how much is used and when it resets', () => {
    expect(windowLine({ kind: 'five-hour', usedFraction: 0.42, resetsAt: inOneHour, status: 'ok', source: 'provider' }, now)).toEqual({ title: '5-hour window', used: 0.42, text: '42% used, resets in 1h 0m', tone: 'neutral' })
  })
  it('never shows a blocked or an unknown window as unused', () => {
    expect(windowLine({ kind: 'weekly', resetsAt: inOneHour, status: 'blocked', source: 'provider' }, now)).toMatchObject({ used: 1, text: 'Limit reached, resets in 1h 0m', tone: 'error' })
    expect(windowLine({ kind: 'weekly', status: 'ok', source: 'provider' }, now)).toMatchObject({ used: undefined, text: 'Not reported how much is used' })
  })
})

describe('the loop metrics', () => {
  it('count merged tasks, those that needed no fix, blocked ones and the fix runs by kind', async () => {
    const { loopMetrics } = await import('../src/editions/autopilot/shared/usage')
    const m = loopMetrics([
      { phase: 'merged', fixAttempts: 0 },
      { phase: 'merged', fixAttempts: 2, fixCounts: { checks: 1, review: 1, merge: 0 } },
      { phase: 'blocked', fixAttempts: 5, fixCounts: { checks: 4, review: 0, merge: 1 } },
      { phase: 'waiting-review' }
    ])
    expect(m).toEqual({ tasks: 4, merged: 2, blocked: 1, firstPass: 1, fixRuns: { checks: 5, review: 1, merge: 1 }, highRisk: 0 })
  })
})
