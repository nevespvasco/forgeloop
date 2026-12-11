import { describe, expect, it } from 'vitest'
import type { RunSummary } from '../src/shared/domain'
import { boardTabs, columnOfRun, INBOX_COLUMNS, statusOfRun, toBoardTask, toInboxItem } from '../src/renderer/src/kit/board'

const run = (over: Partial<RunSummary>): RunSummary =>
  ({ id: 'r1', factoryId: 'f', factoryName: 'Release notes', status: 'succeeded', startedAt: 1_000, finishedAt: 61_000, input: '  Summarise\nthe merged PRs ', stepCount: 2, models: ['claude'], ...over }) as unknown as RunSummary

describe('the board in the kit', () => {
  it('puts every run state in one of the four columns', () => {
    const statuses = (['awaiting-approval', 'running', 'succeeded', 'failed', 'cancelled'] as const).map(statusOfRun)
    expect(statuses).toEqual(['waiting', 'running', 'done', 'failed', 'failed'])
    for (const s of statuses) expect(INBOX_COLUMNS.some((c) => c.statuses.includes(s))).toBe(true)
  })

  it('says what the run was asked, how long it took, and names the project when asked', () => {
    const item = toInboxItem(run({}), 'Webshop', 99_000)
    expect(item).toMatchObject({ title: 'Release notes · Webshop', description: 'Summarise the merged PRs', status: 'done', elapsedSeconds: 60, model: 'claude' })
  })

  it('counts a running run up to now and gives a waiting run its two buttons', () => {
    const running = toInboxItem(run({ status: 'running', finishedAt: undefined }), undefined, 31_000)
    expect(running.elapsedSeconds).toBe(30)
    const waiting = toInboxItem(run({ status: 'awaiting-approval', finishedAt: undefined }), undefined, 11_000)
    expect(waiting.waitingSeconds).toBe(10)
    expect(waiting.approval?.approveLabel).toBe('Open run')
  })

  it('gives the board task no approval: whatever a run waits for is answered in the run', () => {
    const task = toBoardTask(run({ status: 'awaiting-approval', finishedAt: undefined, stepCount: 4, models: ['a', 'b'] }), undefined, 11_000)
    expect('approval' in task).toBe(false)
    expect(task).toMatchObject({ status: 'waiting', statusText: 'Waiting for you', agent: 'a, b', searches: 2, toolCalls: 4, waitingSeconds: 10 })
  })

  it('counts the tabs per column and puts each run in its column', () => {
    expect(columnOfRun(run({ status: 'cancelled' }))).toBe('failed')
    expect(columnOfRun(run({ status: 'awaiting-approval' }))).toBe('needs-you')
    const tabs = boardTabs({ 'needs-you': 1, done: 2 })
    expect(tabs[0]).toEqual({ id: 'all', label: 'All', count: 3 })
    expect(tabs.map((t) => t.id)).toEqual(['all', ...INBOX_COLUMNS.map((c) => c.id)])
  })
})
