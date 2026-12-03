import { describe, expect, it } from 'vitest'
import { defaultPullTarget, describePull, pullTargets } from '../src/renderer/src/lib/git'

const branches = [
  { remote: 'origin', branch: 'develop' },
  { remote: 'origin', branch: 'feature/login' },
  { remote: 'origin', branch: 'main' },
  { remote: 'upstream', branch: 'main' }
]

describe('pull targets', () => {
  it('lists remote branches as remote/branch', () => {
    expect(pullTargets({ branches }).map((t) => t.value)).toEqual(['origin/develop', 'origin/feature/login', 'origin/main', 'upstream/main'])
    expect(pullTargets({ branches })[1]).toEqual({ value: 'origin/feature/login', remote: 'origin', branch: 'feature/login' })
    expect(pullTargets({ branches: [] })).toEqual([])
  })

  it('starts on the upstream of the current branch, else the first one', () => {
    const targets = pullTargets({ branches })
    expect(defaultPullTarget({ upstream: 'origin/main' }, targets)?.value).toBe('origin/main')
    expect(defaultPullTarget({ upstream: 'origin/gone' }, targets)?.value).toBe('origin/develop')
    expect(defaultPullTarget({}, targets)?.value).toBe('origin/develop')
    expect(defaultPullTarget({}, [])).toBeUndefined()
  })
})

describe('describePull', () => {
  it('says what changed, with the right plurals', () => {
    expect(describePull({ remote: 'origin', branch: 'main', commits: 0, files: 0 })).toBe('Already up to date with origin/main.')
    expect(describePull({ remote: 'origin', branch: 'main', commits: 1, files: 1 })).toBe('1 commit, 1 file from origin/main.')
    expect(describePull({ remote: 'origin', branch: 'develop', commits: 3, files: 5 })).toBe('3 commits, 5 files from origin/develop.')
  })
})
