import { describe, expect, it } from 'vitest'
import type { RunEvent } from '../src/shared/domain'
import { addEvidence, evidenceFrom, evidenceGaps, renderEvidence, riskBand, withEvidence, type Evidence } from '../src/editions/autopilot/shared/evidence'
import { decideMerge, type MergeInput } from '../src/editions/autopilot/shared/merge-gate'

const SHA = 'a'.repeat(40)
const round = (results: { category: string; verdict: 'pass' | 'fail'; warnings?: string[] }[]): RunEvent => ({ type: 'verification.round', path: 'verify', round: 1, results: results.map((r) => ({ findings: [], ...r })) } as unknown as RunEvent)
const evidence = (over: Partial<Evidence> = {}): Evidence => ({ sha: SHA, at: 1, source: 'work', passed: ['baseline', 'review'], failed: [], warnings: [], paths: ['src/a.ts'], risk: 'low', riskReasons: [], ...over })

describe('how risky a change is', () => {
  it('is high for security-sensitive code or a workflow, medium for data, api or many files, low otherwise', () => {
    expect(riskBand({ categories: ['baseline', 'security'], paths: ['src/a.ts'] }).band).toBe('high')
    expect(riskBand({ categories: ['baseline'], paths: ['.github/workflows/ci.yml'] }).band).toBe('high')
    expect(riskBand({ categories: ['baseline'], paths: ['src/main/index.ts'] }).band).toBe('high')
    expect(riskBand({ categories: ['baseline', 'data'], paths: ['src/a.ts'] }).band).toBe('medium')
    expect(riskBand({ categories: ['baseline'], paths: Array.from({ length: 13 }, (_, n) => `src/f${n}.ts`) }).band).toBe('medium')
    expect(riskBand({ categories: ['baseline'], paths: Array.from({ length: 41 }, (_, n) => `src/f${n}.ts`) }).band).toBe('high')
    expect(riskBand({ categories: ['baseline', 'review'], paths: ['src/a.ts'] })).toEqual({ band: 'low', reasons: [] })
  })
})

describe('the evidence of a run', () => {
  it('is the last verification round, with what passed, what did not, and the warnings', () => {
    const events = [round([{ category: 'baseline', verdict: 'fail' }]), round([{ category: 'baseline', verdict: 'pass' }, { category: 'acceptance', verdict: 'pass', warnings: ['renamed a helper'] }, { category: 'bogus', verdict: 'pass' }])]
    const made = evidenceFrom(events, { sha: SHA, at: 5, source: 'work', paths: ['src/a.ts'] })
    expect(made).toMatchObject({ sha: SHA, passed: ['baseline', 'acceptance'], failed: [], warnings: ['renamed a helper'], risk: 'low' })
    expect(evidenceFrom([], { sha: SHA, at: 5, source: 'work', paths: [] })).toBeUndefined()
  })
  it('keeps the newest few, one per commit', () => {
    let list: Evidence[] | undefined
    for (let n = 0; n < 12; n++) list = addEvidence(list, evidence({ sha: String(n).repeat(40).slice(0, 40) }))
    expect(list).toHaveLength(8)
    expect(addEvidence(list, evidence({ sha: list![7]!.sha, passed: ['baseline'] })).filter((e) => e.sha === list![7]!.sha)).toHaveLength(1)
  })
})

describe('what the gate asks of the evidence', () => {
  it('no record for this very commit is not a pass, and a failed category is a no', () => {
    expect(evidenceGaps(undefined, SHA)).toHaveLength(1)
    expect(evidenceGaps(evidence({ sha: 'b'.repeat(40) }), SHA)).toHaveLength(1)
    expect(evidenceGaps(evidence({ failed: ['security'] }), SHA)[0]).toMatch(/Security review did not pass/)
    expect(evidenceGaps(evidence(), SHA)).toEqual([])
  })
  it('a rule can only ask for more: touching a path needs its category to have passed', () => {
    const rules = [{ pathPrefix: 'src/main/', category: 'security' as const }]
    expect(evidenceGaps(evidence({ paths: ['src/main/x.ts'] }), SHA, rules)[0]).toMatch(/touches src\/main\/ and Security review has not passed/)
    expect(evidenceGaps(evidence({ paths: ['src/main/x.ts'], passed: ['security'] }), SHA, rules)).toEqual([])
    expect(evidenceGaps(evidence({ paths: ['src/a.ts'] }), SHA, rules)).toEqual([])
  })
  const input: MergeInput = { baseBranch: 'develop', draft: false, checks: 'success', humanApproved: true, changesRequested: false, mergeable: 'clean', threads: [], comments: [], headSha: SHA }
  const cfg = { prodBranches: ['main'], integrationBranch: 'develop' }
  it('is only asked when the project requires evidence', () => {
    expect(decideMerge(input, cfg).allowed).toBe(true)
    expect(decideMerge(input, { ...cfg, requireEvidence: true }).reasons.join(' ')).toMatch(/no record of the checks/)
    expect(decideMerge({ ...input, evidence: evidence() }, { ...cfg, requireEvidence: true }).allowed).toBe(true)
  })
})

describe('the evidence in the description', () => {
  it('is one marked section that is replaced, never repeated, with warnings as inert code', () => {
    const list = [evidence({ warnings: ['Ping @octocat'], risk: 'medium', riskReasons: ['it touches stored data'] })]
    const section = renderEvidence(list)
    expect(section).toContain('Risk: **medium** (it touches stored data)')
    expect(section).toContain('| Project checks | passed |')
    expect(section.replace(/`[^`]*`/g, '')).not.toContain('@octocat')
    const once = withEvidence('My description', list)
    const twice = withEvidence(once, [evidence({ failed: ['security'], passed: [] })])
    expect(twice.match(/evidence:start/g)).toHaveLength(1)
    expect(twice).toContain('My description')
    expect(twice).toContain('**not passed**')
    expect(withEvidence('x', [])).toBe('x')
  })
})
