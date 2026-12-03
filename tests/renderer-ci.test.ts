import { describe, expect, it } from 'vitest'
import type { RunEvent } from '../src/shared/domain'
import { CI_BADGE, checkBadge, fixSummary, prRefOf, shortSha, sortChecks } from '../src/renderer/src/lib/ci'
import { needsPush } from '../src/renderer/src/lib/git'
import { publishChoices } from '../src/renderer/src/lib/publish'
import { IntegrationsSettingsSchema } from '../src/shared/domain'

const ev = (e: object): RunEvent => ({ seq: 1, ts: 1, runId: 'r', ...e }) as RunEvent

describe('checks in the UI', () => {
  it('labels every state, including the ones that need a person', () => {
    expect(checkBadge({ status: 'in_progress', conclusion: null })).toEqual({ tone: 'warning', label: 'Running' })
    expect(checkBadge({ status: 'queued', conclusion: null }).label).toBe('Queued')
    expect(checkBadge({ status: 'completed', conclusion: 'success' }).tone).toBe('success')
    expect(checkBadge({ status: 'completed', conclusion: 'timed_out' })).toEqual({ tone: 'error', label: 'Timed out' })
    expect(checkBadge({ status: 'completed', conclusion: 'action_required' }).label).toBe('Needs attention')
    expect(Object.keys(CI_BADGE)).toEqual(['success', 'failure', 'pending', 'none'])
  })

  it('puts failures first, then running, then the rest', () => {
    const sorted = sortChecks([
      { name: 'z-lint', status: 'completed', conclusion: 'success' },
      { name: 'a-e2e', status: 'in_progress', conclusion: null },
      { name: 'm-build', status: 'completed', conclusion: 'failure' },
      { name: 'b-skip', status: 'completed', conclusion: 'skipped' }
    ] as const)
    expect(sorted.map((c) => c.name)).toEqual(['m-build', 'a-e2e', 'b-skip', 'z-lint'])
  })

  it('knows which work items are pull requests, and shortens SHAs', () => {
    expect(prRefOf({ source: 'github', repo: 'acme/api', number: 7, kind: 'pr' })).toEqual({ repo: 'acme/api', number: 7 })
    expect(prRefOf({ source: 'github', repo: 'acme/api', number: 7, kind: 'issue' })).toBeUndefined()
    expect(prRefOf({ source: 'notion', pageId: 'a'.repeat(32) })).toBeUndefined()
    expect(shortSha('0123456789abcdef')).toBe('0123456')
    expect(shortSha(undefined)).toBe('')
  })

  it('summarises the attempts and the reason for the last skip', () => {
    expect(fixSummary({ fixedShas: ['a'.repeat(40)], maxAttempts: 2 })).toBe('1 of 2 fix attempts used')
    expect(fixSummary({ fixedShas: [], maxAttempts: 2, lastSkip: 'Gave up after 2 automatic fix attempts.' })).toMatch(/^0 of 2 fix attempts used\. Gave up/)
  })
})

describe('push after a fix', () => {
  const committed = ev({ type: 'git.committed', sha: 'abc', files: ['a.ts'], message: 'fix' })
  const pushed = ev({ type: 'git.pushed', remote: 'origin', branch: 'fix/ci', repo: 'acme/api', sha: 'abc' })
  it('is due only after a commit that was not pushed yet', () => {
    expect(needsPush([])).toEqual({ committed: false })
    expect(needsPush([committed])).toEqual({ committed: true })
    expect(needsPush([committed, pushed])).toMatchObject({ committed: true, pushed: { branch: 'fix/ci' } })
    // A newer commit makes the earlier push stale: it has to be pushed again.
    expect(needsPush([committed, pushed, committed])).toEqual({ committed: true })
  })
})

describe('where a result can go', () => {
  const settings = IntegrationsSettingsSchema.parse({ github: { enabled: true } })
  it('offers the description only for pull requests, and disables it while GitHub is off', () => {
    const pr = { ref: { source: 'github', repo: 'acme/api', number: 7, kind: 'pr' }, title: 't', url: 'u' } as const
    const issue = { ...pr, ref: { ...pr.ref, kind: 'issue' } } as const
    expect(publishChoices(pr, settings).find((c) => c.id === 'github-pr-description')).toMatchObject({ target: { kind: 'github-pr-description', repo: 'acme/api', number: 7 } })
    expect(publishChoices(issue, settings).some((c) => c.id === 'github-pr-description')).toBe(false)
    const off = IntegrationsSettingsSchema.parse({})
    expect(publishChoices(pr, off).find((c) => c.id === 'github-pr-description')?.disabledReason).toMatch(/Turn on GitHub/)
  })
})
