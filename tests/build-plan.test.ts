import { describe, expect, it } from 'vitest'
import { isSafeSpecPath, parseBuildPlan } from '@shared/build-plan'

const block = (value: unknown) => 'The plan.\n\n```build-plan\n' + JSON.stringify(value) + '\n```\n'

describe('build plan', () => {
  it('reads the specs and the decisions of the last block', () => {
    const plan = parseBuildPlan(block({ e2eSpecs: ['e2e/title.spec.ts', 'e2e/discover.spec.ts'], decisions: ['Send only the ids to the browser, not the whole list.'] }))
    expect(plan.e2eSpecs).toEqual(['e2e/title.spec.ts', 'e2e/discover.spec.ts'])
    expect(plan.decisions).toEqual(['Send only the ids to the browser, not the whole list.'])
  })
  it('drops every spec that is not a safe relative path', () => {
    const hostile = ['../outside.spec.ts', '/etc/passwd.ts', '-rf.spec.ts', 'e2e/.hidden.spec.ts', 'a b.spec.ts', 'e2e/$(x).spec.ts', 'e2e/ok.spec.ts', 'README.md', 'e2e/../../x.ts', 42]
    expect(parseBuildPlan(block({ e2eSpecs: hostile })).e2eSpecs).toEqual(['e2e/ok.spec.ts'])
    expect(isSafeSpecPath('e2e/title.spec.ts')).toBe(true)
    expect(isSafeSpecPath('e2e/../x.spec.ts')).toBe(false)
  })
  it('caps and cleans the decisions and ignores a block that is not JSON or not there', () => {
    const plan = parseBuildPlan(block({ decisions: Array.from({ length: 9 }, (_, i) => `d${i}\u0007${'x'.repeat(400)}`) }))
    expect(plan.decisions).toHaveLength(5)
    expect(plan.decisions[0]?.length).toBeLessThanOrEqual(300)
    expect(plan.decisions[0]).not.toMatch(/\u0007/)
    expect(parseBuildPlan('```build-plan\nnot json\n```')).toEqual({ e2eSpecs: [], decisions: [], routes: [] })
    expect(parseBuildPlan('no block')).toEqual({ e2eSpecs: [], decisions: [], routes: [] })
  })
})

describe('the decisions in the pull request (ADR-0159)', () => {
  it('come from the last plan that succeeded, and from nothing else', async () => {
    const { decisionsOfRun } = await import('../src/core/integrations/pull-request')
    const sr = (status: string, output: string) => ({ stepId: 'plan', status, output })
    const out = (d: string[]) => '```build-plan\n' + JSON.stringify({ e2eSpecs: [], decisions: d }) + '\n```'
    expect(decisionsOfRun({ stepRuns: [sr('succeeded', out(['old'])), sr('succeeded', out(['Send only ids'])), sr('failed', out(['half']))] } as never)).toEqual(['Send only ids'])
    expect(decisionsOfRun({ stepRuns: [] } as never)).toEqual([])
    expect(decisionsOfRun({ stepRuns: [{ stepId: 'implement', status: 'succeeded', output: out(['no']) }] } as never)).toEqual([])
  })
})

describe('the routes of a plan and the pictures of them (ADR-0168)', () => {
  const block = (routes: unknown) => '```build-plan\n' + JSON.stringify({ e2eSpecs: [], decisions: [], routes }) + '\n```'
  it('keeps plain paths on the app and nothing else, at most five', () => {
    const bad = ['http://evil.test/', '//evil.test', '/a/../b', '/a?x=1', '/a#b', 'a/b', '/a b', '/' + 'x'.repeat(120), 5]
    expect(parseBuildPlan(block(['/', '/movies', '/movies/1/', ...bad])).routes).toEqual(['/', '/movies', '/movies/1/'])
    expect(parseBuildPlan(block(['/a', '/b', '/c', '/d', '/e', '/f'])).routes).toHaveLength(5)
    expect(parseBuildPlan('no block').routes).toEqual([])
  })
})

describe('the plan names few specs', () => {
  it('keeps at most three end-to-end specs, so a round of checks stays short', () => {
    const many = ['a', 'b', 'c', 'd', 'e', 'f'].map((n) => `e2e/${n}.spec.ts`)
    expect(parseBuildPlan('```build-plan\n' + JSON.stringify({ e2eSpecs: many }) + '\n```').e2eSpecs).toEqual(many.slice(0, 3))
  })
})
