import { describe, expect, it } from 'vitest'
import type { RunEvent, StepRun } from '../src/shared/domain'
import { buildTaskReport, formatMs, formatTokens } from '../src/editions/autopilot/shared/report'

const step = (path: string, tokens: number, from: number, to: number, kind: StepRun['kind'] = 'refine'): StepRun =>
  ({ path, stepId: path.split('/').pop() as string, title: path, kind, status: 'succeeded', output: '', startedAt: from + 1000, finishedAt: to + 1000, usage: { inputTokens: tokens, outputTokens: 0 } }) as StepRun
const round = (n: number, failing: string[]): RunEvent =>
  ({ type: 'verification.round', path: 'verify', round: n, results: ['review', 'ui', 'data'].map((category) => ({ category, verdict: failing.includes(category) ? 'fail' : 'pass', findings: [] })) }) as unknown as RunEvent

describe('the report of a task run', () => {
  const steps = [step('verify#1/fixes', 500_000, 0, 60_000), step('verify#1/ui', 100_000, 60_000, 90_000), step('verify#2/fixes', 700_000, 100_000, 220_000), step('verify#3/fixes', 600_000, 230_000, 300_000), step('verify#3/data', 100_000, 300_000, 330_000)]
  const run = { stepRuns: steps, status: 'failed' as const, error: 'Verification did not pass', usage: { inputTokens: 2_000_000, outputTokens: 50_000 }, startedAt: 1000, finishedAt: 601_000 }

  it('reports each round: what failed, what it cost and how long it took', () => {
    const report = buildTaskReport(run, [round(1, ['ui']), round(2, ['data']), round(3, ['review'])])
    expect(report.loops).toHaveLength(1)
    expect(report.loops[0]?.rounds).toEqual([
      { round: 1, failing: ['ui'], tokens: 600_000, ms: 90_000 },
      { round: 2, failing: ['data'], tokens: 700_000, ms: 120_000 },
      { round: 3, failing: ['review'], tokens: 700_000, ms: 100_000 }
    ])
    expect(report.totalTokens).toBe(2_050_000)
    expect(report.totalMs).toBe(600_000)
    expect(report.costliest?.stepId).toBe('fixes')
  })

  it('says when the failing checks keep changing, which more rounds will not settle', () => {
    const report = buildTaskReport(run, [round(1, ['ui']), round(2, ['data']), round(3, ['review'])])
    expect(report.notes.some((n) => n.includes('change from round to round'))).toBe(true)
    expect(report.notes[0]).toBe('Verification did not pass')
  })

  it('does not say it when one check fails every time, or when no verdicts were kept', () => {
    expect(buildTaskReport(run, [round(1, ['ui']), round(2, ['ui']), round(3, ['ui'])]).notes.some((n) => n.includes('change from round'))).toBe(false)
    const none = buildTaskReport(run, [])
    expect(none.loops[0]?.rounds.every((r) => r.failing === null)).toBe(true)
  })

  it('formats time and tokens for a person', () => {
    expect(formatMs(30_000)).toBe('30 s')
    expect(formatMs(15 * 60_000)).toBe('15 min')
    expect(formatMs(95 * 60_000)).toBe('1 h 35 min')
    expect(formatTokens(2_300_000)).toBe('2.3M')
    expect(formatTokens(45_000)).toBe('45k')
  })
})
