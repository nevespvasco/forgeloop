import { describe, expect, it } from 'vitest'
import { compareTrajectories, matchTrajectory, stepIdOf, trajectoryOf, type RunFacts } from '../src/shared/trajectory'

const prefixes = { unjudged: 'Could not be judged', verification: 'Did not pass', stalledMarker: 'in each of the last' }
const facts = (extra: Partial<RunFacts>): RunFacts => ({ status: 'failed', prefixes, stepPaths: [], rounds: [], ...extra })

describe('a run reduced to facts (ADR-0127)', () => {
  it('drops the pass mark and the folder from a step path', () => {
    expect(stepIdOf('verify#2/base')).toBe('base')
    expect(stepIdOf('fix')).toBe('fix')
  })
  it('tells the ways a verified loop ends apart, the unjudged one first', () => {
    const end = (status: string, error?: string) => trajectoryOf(facts({ status, ...(error ? { error } : {}) })).end
    expect(end('succeeded')).toBe('succeeded')
    expect(end('cancelled')).toBe('cancelled')
    expect(end('failed', 'Could not be judged: x')).toBe('unjudged')
    expect(end('failed', 'Did not pass: a failed in each of the last 3 rounds')).toBe('stalled')
    expect(end('failed', 'Did not pass: rounds ran out')).toBe('verification')
    expect(end('failed', 'boom')).toBe('failed-other')
  })
  it('counts calls per step id and lists what failed per round', () => {
    const t = trajectoryOf(facts({
      stepPaths: ['verify#1/fix', 'verify#1/base', 'verify#2/fix', 'verify#2/base'],
      rounds: [[{ category: 'baseline', verdict: 'fail' }, { category: 'security', verdict: 'pass' }], [{ category: 'baseline', verdict: 'pass' }]]
    }))
    expect(t.calls).toEqual({ fix: 2, base: 2 })
    expect(t.rounds).toBe(2)
    expect(t.failing).toEqual([['baseline'], []])
  })
})

describe('checking and comparing', () => {
  const t = trajectoryOf(facts({ status: 'succeeded', stepPaths: ['a'], rounds: [[{ category: 'baseline', verdict: 'pass' }]] }))
  it('says what differs from an expectation, and nothing when it matches', () => {
    expect(matchTrajectory(t, { end: 'succeeded', rounds: 1, calls: { a: 1 } })).toEqual([])
    expect(matchTrajectory(t, { end: 'unjudged', rounds: 2, calls: { a: 3 } })).toHaveLength(3)
  })
  it('lists only the cases that behave differently between two builds', () => {
    const older = { same: t, moved: t, gone: t }
    const newer = { same: t, moved: { ...t, end: 'unjudged' as const, rounds: 2 }, fresh: t }
    expect(compareTrajectories(older, newer)).toEqual([
      { id: 'fresh', changes: ['new case'] },
      { id: 'gone', changes: ['missing in the newer run'] },
      { id: 'moved', changes: ['end: succeeded → unjudged', 'rounds: 1 → 2'] }
    ])
  })
})
