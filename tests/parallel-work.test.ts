import { describe, expect, it } from 'vitest'
import { ignoresExistingBranches, parallelBranches, parallelWorkMessage } from '@autopilot/shared/parallel-work'

describe('work that already exists for a task (ADR-0166)', () => {
  it('finds a branch that names the task, whatever the case, and not the autopilot’s own', () => {
    expect(parallelBranches('MR-017', ['main', 'develop', 'feature/mr-017-jellyfin-library', 'autopilot/MR-017-x-abc', 'feature/other'])).toEqual(['feature/mr-017-jellyfin-library'])
  })
  it('wants the id to stand alone in the name', () => {
    expect(parallelBranches('MR-017', ['feature/mr-0170', 'feature/xmr-017', 'feature/mr-017'])).toEqual(['feature/mr-017'])
    expect(parallelBranches('MR-01', ['feature/mr-017'])).toEqual([])
  })
  it('reads a remote branch as the branch, once, and shows only plain names', () => {
    expect(parallelBranches('A-1', ['refs/remotes/origin/fix/a-1', 'fix/a-1', 'fix/a-1 $(rm)'])).toEqual(['fix/a-1'])
  })
  it('matches nothing for an id that is not a plain token', () => {
    expect(parallelBranches('.*', ['anything'])).toEqual([])
    expect(parallelBranches('a b', ['a b'])).toEqual([])
  })
  it('is bounded and says it in fixed words', () => {
    expect(parallelBranches('T-1', Array.from({ length: 20_000 }, (_, i) => `x/t-1-${i}`)).length).toBeLessThanOrEqual(3)
    expect(parallelWorkMessage('MR-017', ['feature/mr-017'])).toContain('autopilot:ignore-existing-branches')
  })
  it('reads the label only when it is exact', () => {
    expect(ignoresExistingBranches(['bug', ' Autopilot:Ignore-Existing-Branches '])).toBe(true)
    expect(ignoresExistingBranches(['autopilot:ignore-existing'])).toBe(false)
    expect(ignoresExistingBranches(undefined)).toBe(false)
  })
})
