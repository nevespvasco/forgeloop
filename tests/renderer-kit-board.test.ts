import { describe, expect, it } from 'vitest'
import type { RunSummary } from '../src/shared/domain'
import { INBOX_COLUMNS, statusOfRun, toInboxItem } from '../src/renderer/src/kit/board'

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
})
