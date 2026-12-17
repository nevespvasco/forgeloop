import { describe, expect, it } from 'vitest'
import { assertNotProd, branchIssues, branchMatches, isProdBranch, taskBase } from '@autopilot/shared/branch-guard'
import { assertMergeAllowed, decideMerge, type MergeInput } from '@autopilot/shared/merge-gate'
import { expectedBefore, mayMove, stateFor } from '@autopilot/shared/state-map'
import { branchNameFor, extractTaskIds, suggestSignal, tasksReached } from '@autopilot/shared/promotion'
import { estimateFraction, planBatch, recordSpend, SAFETY_FACTOR, DEFAULT_SIZE_FRACTION } from '@autopilot/shared/projection'
import { HARD_LIMIT, reviewRoles, subagentCount, tierForRole } from '@autopilot/shared/subagents'
import { isAllowedSource, LEARN_THRESHOLD, orderSkills, parseRepoPin, recordPattern, trustFromScan } from '@autopilot/shared/skills-policy'
import { blockReason } from '@autopilot/shared/failure'
import type { Evidence } from '@autopilot/shared/evidence'
import { defaultProjectConfig } from '@autopilot/shared/types'
import { parseProjectConfig } from '@core/editions/autopilot/config'

const cfg = { integrationBranch: 'develop', prodBranches: ['main', 'master', 'release/*'] }

describe('production guard', () => {
  it('matches exact names, prefixes and refs', () => {
    expect(branchMatches('main', 'refs/heads/main')).toBe(true)
    expect(branchMatches('release/*', 'release/1.2')).toBe(true)
    expect(branchMatches('release/*', 'releases')).toBe(false)
    expect(isProdBranch('origin/master', cfg.prodBranches)).toBe(true)
    expect(isProdBranch('develop', cfg.prodBranches)).toBe(false)
  })
  it('refuses every action on a production branch', () => {
    for (const action of ['pull-request', 'push', 'merge', 'worktree', 'write'] as const) expect(() => assertNotProd('main', cfg, action)).toThrow(/production/)
    expect(() => assertNotProd('develop', cfg, 'push')).not.toThrow()
  })
  it('will not switch on without a real integration branch', () => {
    expect(branchIssues({ integrationBranch: '', prodBranches: ['main'] })).not.toEqual([])
    expect(branchIssues({ integrationBranch: 'main', prodBranches: ['main'] }).join(' ')).toMatch(/production/)
    expect(branchIssues({ integrationBranch: 'develop', prodBranches: ['main'] }, ['main'])).toHaveLength(1)
    expect(branchIssues({ integrationBranch: 'develop', prodBranches: ['main'] }, ['main', 'develop'])).toEqual([])
  })
})

const good: MergeInput = { baseBranch: 'develop', draft: false, checks: 'success', humanApproved: true, changesRequested: false, mergeable: 'clean', threads: [{ id: 't', resolved: true }], comments: [{ id: 'c', verdict: 'clear' }] }

describe('merge gate', () => {
  it('allows the merge when every condition holds', () => {
    expect(decideMerge(good, cfg)).toEqual({ allowed: true, reasons: [] })
    expect(() => assertMergeAllowed(good, cfg)).not.toThrow()
  })
  it.each([
    ['production target', { baseBranch: 'main' }],
    ['other target', { baseBranch: 'feature/x' }],
    ['draft', { draft: true }],
    ['failing checks', { checks: 'failure' as const }],
    ['pending checks', { checks: 'pending' as const }],
    ['no checks', { checks: 'none' as const }],
    ['no human approval', { humanApproved: false }],
    ['changes requested', { changesRequested: true }],
    ['conflicts', { mergeable: 'conflicting' as const }],
    ['unknown mergeability', { mergeable: 'unknown' as const }],
    ['open thread', { threads: [{ id: 't', resolved: false }] }],
    ['pending topic', { comments: [{ id: 'c', verdict: 'pending' as const }] }],
    ['unsure topic', { comments: [{ id: 'c', verdict: 'unsure' as const }] }],
    ['comment never judged', { comments: [{ id: 'c' }] }]
  ])('refuses: %s', (_name, patch) => {
    const decision = decideMerge({ ...good, ...patch }, cfg)
    expect(decision.allowed).toBe(false)
    expect(decision.reasons.length).toBeGreaterThan(0)
    expect(() => assertMergeAllowed({ ...good, ...patch }, cfg)).toThrow(/Not merging|production/)
  })
})

describe('merge gate for a solo project (ADR-0112)', () => {
  const solo = { ...cfg, mergeWithoutApproval: true, requireEvidence: false }
  const SHA = 'a'.repeat(40)
  const proof: Evidence = { sha: SHA, at: 1, source: 'work', passed: ['baseline'], failed: [], warnings: [], paths: ['src/a.ts'], risk: 'low', riskReasons: [] }
  const ready: MergeInput = { ...good, humanApproved: false, headSha: SHA, evidence: proof }
  it('an older stored setup without the field loads switched off, and a stored true is kept', () => {
    expect(parseProjectConfig({}).mergeWithoutApproval).toBe(false)
    expect(parseProjectConfig({ integrationBranch: 'develop' }).mergeWithoutApproval).toBe(false)
    expect(parseProjectConfig({ mergeWithoutApproval: true }).mergeWithoutApproval).toBe(true)
  })
  it('is off by default: an approval is still needed', () => {
    expect(decideMerge({ ...good, humanApproved: false }, cfg).reasons.join(' ')).toMatch(/No person has approved/)
    expect(defaultProjectConfig().mergeWithoutApproval).toBe(false)
  })
  it('merges with no approval once everything else holds', () => {
    expect(decideMerge(ready, solo)).toEqual({ allowed: true, reasons: [] })
    expect(() => assertMergeAllowed(ready, solo)).not.toThrow()
  })
  it('waits for a person when the change goes beyond the task, and a person\'s approval lets it through (ADR-0145)', () => {
    const beyond = { ...ready, evidence: { ...proof, warnings: ['kept the list in one browser', 'renamed the selection'] } }
    expect(decideMerge(beyond, solo).reasons.join(' ')).toMatch(/goes beyond the task \(2 things nobody asked for\)/)
    expect(decideMerge({ ...beyond, humanApproved: true }, solo)).toEqual({ allowed: true, reasons: [] })
    // A project that needs an approval anyway is unchanged: the approval it already asks for covers it.
    const withEvidence = { ...cfg, requireEvidence: true }
    expect(decideMerge({ ...beyond, humanApproved: true }, withEvidence)).toEqual({ allowed: true, reasons: [] })
    expect(decideMerge(beyond, withEvidence).reasons.join(' ')).not.toMatch(/beyond the task/)
  })
  it('always asks for the record of the checks on the latest commit, even when evidence is not required', () => {
    expect(decideMerge({ ...ready, evidence: undefined }, solo).reasons.join(' ')).toMatch(/no record of the checks/)
    expect(decideMerge({ ...ready, evidence: { ...proof, sha: 'b'.repeat(40) } }, solo).allowed).toBe(false)
    expect(decideMerge({ ...ready, evidence: { ...proof, failed: ['security'] } }, solo).allowed).toBe(false)
  })
  it.each([
    ['production target', { baseBranch: 'main' }],
    ['other target', { baseBranch: 'feature/x' }],
    ['draft', { draft: true }],
    ['failing checks', { checks: 'failure' as const }],
    ['pending checks', { checks: 'pending' as const }],
    ['no checks', { checks: 'none' as const }],
    ['changes requested', { changesRequested: true }],
    ['conflicts', { mergeable: 'conflicting' as const }],
    ['unknown mergeability', { mergeable: 'unknown' as const }],
    ['open thread', { threads: [{ id: 't', resolved: false }] }],
    ['pending topic', { comments: [{ id: 'c', verdict: 'pending' as const }] }],
    ['unsure topic', { comments: [{ id: 'c', verdict: 'unsure' as const }] }],
    ['an older pull request on the same files', { waitsFor: [{ task: 'A-2', files: ['src/a.ts'] }] }],
    ['a change beyond the task', { evidence: { ...proof, warnings: ['renamed the selection everywhere'] } }]
  ])('still refuses: %s', (_name, patch) => {
    expect(decideMerge({ ...ready, ...patch }, solo).allowed).toBe(false)
    expect(() => assertMergeAllowed({ ...ready, ...patch }, solo)).toThrow(/Not merging|production/)
  })
})

describe('state map and promotion', () => {
  const map = { taken: 'In progress', 'pr-opened': 'In review', 'merged-integration': 'Testing', promoted: 'Done' }
  it('moves nothing for an unmapped event', () => {
    expect(stateFor('blocked', map)).toBeUndefined()
    expect(stateFor('taken', map)).toBe('In progress')
  })
  it('does not move a task a person moved by hand', () => {
    expect(mayMove('In review', expectedBefore('merged-integration', map, ['Todo']))).toBe(true)
    expect(mayMove('Backlog', expectedBefore('merged-integration', map, ['Todo']))).toBe(false)
    expect(mayMove('Done', expectedBefore('promoted', map, ['Todo']))).toBe(false)
    expect(mayMove(undefined, ['Todo'])).toBe(false)
  })
  it('finds task ids in branches and commits and nothing else', () => {
    expect(extractTaskIds('autopilot/LIN-123-fix-login and ABC-9')).toEqual(['LIN-123', 'ABC-9'])
    expect(extractTaskIds('utf-8 and sha-256')).toEqual([])
    expect(branchNameFor('LIN-7', 'Fix: the Login!! page')).toBe('autopilot/LIN-7-fix-the-login-page')
    expect(tasksReached([{ sha: 'a', message: 'Merge autopilot/LIN-1-x' }, { sha: 'b', message: 'LIN-2 other', context: 'LIN-9' }], ['LIN-1', 'LIN-9'])).toEqual(['LIN-1', 'LIN-9'])
  })
  it('suggests the most faithful signal the repository offers', () => {
    expect(suggestSignal({ deploymentEnvironments: ['staging', 'Production'], hasReleases: true, prodBranches: ['main'] })).toEqual({ kind: 'deployment', environment: 'Production' })
    expect(suggestSignal({ deploymentEnvironments: [], hasReleases: true, prodBranches: ['main'] })).toEqual({ kind: 'release' })
    expect(suggestSignal({ deploymentEnvironments: [], hasReleases: false, prodBranches: ['main'] })).toEqual({ kind: 'branch', branch: 'main' })
    expect(suggestSignal({ deploymentEnvironments: [], hasReleases: false, prodBranches: [] })).toEqual({ kind: 'none' })
  })
})

describe('projection', () => {
  const tasks = [
    { id: 'a', size: 'L' as const },
    { id: 'b', size: 'XL' as const },
    { id: 'c', size: 'S' as const },
    { id: 'd', size: 'M' as const },
    { id: 'e', size: 'S' as const }
  ]
  it('takes what fits after the reserve, skipping a big one to fit smaller ones', () => {
    const plan = planBatch({ tasks, remaining: 0.6, reserveFraction: 0.2, history: {}, slots: null })
    expect(plan.selected).toEqual(['a', 'c', 'e'])
    expect(plan.deferred.map((d) => d.id).sort()).toEqual(['b', 'd'])
    expect(plan.projectedUse).toBeLessThanOrEqual(0.4)
    expect(plan.of).toBe(5)
    expect(plan.fits).toBe(plan.selected.length)
  })
  it('never selects what the window cannot hold', () => {
    const plan = planBatch({ tasks, remaining: 0.25, reserveFraction: 0.2, history: {}, slots: null })
    expect(plan.selected.every((id) => id === 'c' || id === 'e')).toBe(true)
    expect(planBatch({ tasks, remaining: 0.2, reserveFraction: 0.2, history: {}, slots: null }).selected).toEqual([])
  })
  it('honours the slot limit and an unknown window', () => {
    expect(planBatch({ tasks, remaining: null, reserveFraction: 0.2, history: {}, slots: 2 }).selected).toHaveLength(2)
    expect(planBatch({ tasks, remaining: null, reserveFraction: 0.2, history: {}, slots: null }).selected).toHaveLength(5)
  })
  it('learns from this machine after enough finished tasks', () => {
    let history = {}
    expect(estimateFraction('M', history)).toBe(DEFAULT_SIZE_FRACTION.M)
    for (const f of [0.05, 0.06, 0.07]) history = recordSpend(history, 'M', f)
    expect(estimateFraction('M', history)).toBe(0.06)
    expect(recordSpend(history, 'M', 5)).toEqual(history)
    expect(SAFETY_FACTOR).toBeGreaterThan(1)
  })
})

describe('sub-agents and models', () => {
  it('caps and gates sub-agents', () => {
    expect(subagentCount({ size: 'S', budgetAllows: true, maxParallel: 4 })).toBe(0)
    expect(subagentCount({ size: 'L', budgetAllows: true, maxParallel: 4 })).toBe(1)
    expect(subagentCount({ size: 'XL', budgetAllows: true, maxParallel: 2 })).toBe(2)
    expect(subagentCount({ size: 'XL', budgetAllows: true, maxParallel: 99 })).toBe(HARD_LIMIT)
    expect(subagentCount({ size: 'XL', budgetAllows: false, maxParallel: 4 })).toBe(0)
  })
  it('uses the cheap model to read and the strong one where risk is', () => {
    expect(tierForRole('explore')).toBe('fast')
    expect(tierForRole('implement')).toBe('strong')
    expect(tierForRole('security-review')).toBe('strong')
    // The task coverage judges the whole task: not the cheap model that kept failing it on what a cut copy hid (ADR-0115).
    expect(tierForRole('coverage-review')).toBe('balanced')
    expect(tierForRole('fix')).toBe('balanced')
    expect(reviewRoles({ auth: false, dependencies: false, ui: false, structure: false, data: false })).toEqual(['simple-review'])
    expect(reviewRoles({ auth: true, dependencies: false, ui: true, structure: true, data: false })).toEqual(['simple-review', 'security-review', 'architecture-review', 'design-review'])
  })
})

describe('skills policy', () => {
  const sha = 'a'.repeat(40)
  it('only pinned sources on the list', () => {
    expect(parseRepoPin(`acme/skills@${sha}`)).toEqual({ owner: 'acme', repo: 'skills', sha })
    expect(parseRepoPin('acme/skills@main')).toBeUndefined()
    expect(isAllowedSource({ owner: 'Acme', repo: 'skills', sha }, [`acme/skills@${sha}`])).toBe(true)
    expect(isAllowedSource({ owner: 'acme', repo: 'skills', sha: 'b'.repeat(40) }, [`acme/skills@${sha}`])).toBe(false)
  })
  it('trusts only a clean scan', () => {
    expect(trustFromScan({ ok: true, findings: [{ severity: 'low' }, { severity: 'info' }] })).toBe('trusted')
    expect(trustFromScan({ ok: true, findings: [{ severity: 'medium' }] })).toBe('rejected')
    expect(trustFromScan({ ok: true, findings: [{ severity: 'critical' }] })).toBe('rejected')
    expect(trustFromScan({ ok: false, findings: [] })).toBe('rejected')
    expect(trustFromScan(undefined)).toBe('rejected')
  })
  it('puts the project first', () => {
    const out = orderSkills([{ name: 'x', origin: 'external', hash: '1' }, { name: 'x', origin: 'project', hash: '2' }, { name: 'y', origin: 'learned', hash: '3' }])
    expect(out.map((s) => `${s.name}:${s.origin}`)).toEqual(['x:project', 'y:learned'])
  })
  it('notices a pattern seen in three tasks', () => {
    let counts: Record<string, string[]> = {}
    let ready = false
    for (let i = 0; i < LEARN_THRESHOLD; i++) ({ counts, ready } = recordPattern(counts, 'Run   the  seed script', `T-${i}`))
    expect(ready).toBe(true)
    expect(recordPattern(counts, 'run the seed script', 'T-0').counts).toEqual(counts)
  })
})

describe('failure policy', () => {
  const base = { fixAttempts: 0, maxFixAttempts: 5, checksFailing: false, budgetExhausted: false, unansweredQuestion: false, missingEnvKeys: [], prodAccessNeeded: [] }
  it('carries on until something is really wrong', () => {
    expect(blockReason(base)).toBeUndefined()
    expect(blockReason({ ...base, checksFailing: true, fixAttempts: 4 })).toBeUndefined()
    expect(blockReason({ ...base, checksFailing: true, fixAttempts: 5 })?.reason).toBe('checks-not-green')
    expect(blockReason({ ...base, budgetExhausted: true })?.reason).toBe('budget-exhausted')
    expect(blockReason({ ...base, missingEnvKeys: ['A'] })?.text).toMatch(/A/)
    expect(blockReason({ ...base, prodAccessNeeded: ['STRIPE_KEY'] })?.reason).toBe('missing-access')
  })
  it('has safe defaults', () => {
    const c = defaultProjectConfig()
    expect(c.enabled).toBe(false)
    expect(c.prodBranches).toContain('main')
    expect(c.maxActiveTasks).toBe(1)
  })
})

describe('the base of a task (ADR-0138)', () => {
  it('is the branch it was moved to, otherwise the integration branch', () => {
    expect(taskBase({}, { integrationBranch: 'develop' })).toBe('develop')
    expect(taskBase({ baseBranch: ' ' }, { integrationBranch: 'develop' })).toBe('develop')
    expect(taskBase({ baseBranch: 'feature/nav' }, { integrationBranch: 'develop' })).toBe('feature/nav')
  })
})
