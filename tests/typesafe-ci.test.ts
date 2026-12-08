import { describe, expect, it } from 'vitest'
import type { CiWatch, PrRef, PrStatus } from '../src/shared/ci'
import { CLASSIFY_ABOVE, classifyCiFailure, type CiAssist } from '../src/core/integrations/ci-classify'
import { createCiFix, type CiFixRunRequest } from '../src/core/integrations/ci-fix'

const sha = (c: string) => c.repeat(40)
const REF: PrRef = { repo: 'acme/api', number: 7 }
const failed = { name: 'build', status: 'completed', conclusion: 'failure' } as const
const status = (): PrStatus => ({ ref: REF, state: 'open', draft: false, headSha: sha('a'), headRef: 'fix/x', headRepo: 'acme/api', baseRef: 'main', ci: 'failure', checks: [failed], hasAiSection: false, fetchedAt: 0 })
const watch = (over: Partial<CiWatch> = {}): CiWatch => ({ ref: REF, autoFix: true, maxAttempts: 2, fixedShas: [], addedAt: 1, ...over })

const assist = (answers: Record<string, number>, available = true): CiAssist & { asked: number } => {
  const a = { asked: 0, available: async () => available, noulMany: async () => (a.asked++, answers) }
  return a
}

describe('classifyCiFailure', () => {
  it('calls a failure flaky or infrastructure only when sure, and otherwise a code problem', async () => {
    expect(await classifyCiFailure(assist({ flaky: 0.95, infra: 0.2 }), 'log')).toEqual({ kind: 'flaky', probability: 0.95 })
    expect(await classifyCiFailure(assist({ flaky: 0.3, infra: 0.9 }), 'log')).toEqual({ kind: 'infra', probability: 0.9 })
    const code = await classifyCiFailure(assist({ flaky: CLASSIFY_ABOVE - 0.1, infra: 0.1 }), 'log')
    expect(code?.kind).toBe('code')
  })
  it('has no opinion when unavailable or unanswered, and then asks nothing', async () => {
    const off = assist({ flaky: 1 }, false)
    expect(await classifyCiFailure(off, 'log')).toBeUndefined()
    expect(off.asked).toBe(0)
    expect(await classifyCiFailure(assist({}), 'log')).toBeUndefined()
  })
})

function harness(classify?: Parameters<typeof createCiFix>[0]['classify']) {
  const started: CiFixRunRequest[] = []
  const fix = createCiFix({
    autoFixEnabled: async () => true,
    defaultFactoryId: async () => 'factory-ci-fix',
    fetchLogs: async () => [{ check: failed, log: 'timeout while downloading package' }],
    classify,
    startRun: async (r) => (started.push(r), { runId: 'run1' })
  })
  return { fix, started }
}

describe('red builds with TypeSafe reading the logs', () => {
  it('waits, uses no attempt and explains, when it looks flaky', async () => {
    const { fix, started } = harness(async () => ({ kind: 'flaky', probability: 0.93 }))
    const outcome = await fix.handle(watch(), status())
    expect(started).toHaveLength(0)
    expect(outcome).toMatchObject({ lastFailure: { sha: sha('a'), kind: 'flaky', probability: 0.93 } })
    expect(outcome && 'fixedShas' in outcome).toBe(false)
    expect((outcome as { lastSkip: string }).lastSkip).toMatch(/flaky check.*93%.*Fix now/)
  })

  it('still starts the fix, and records the verdict, when it says code', async () => {
    const { fix, started } = harness(async () => ({ kind: 'code', probability: 0.9 }))
    const outcome = await fix.handle(watch(), status())
    expect(started).toHaveLength(1)
    expect(outcome).toMatchObject({ fixedShas: [sha('a')], lastFailure: { kind: 'code' } })
  })

  it('"Fix now" always runs, without asking TypeSafe', async () => {
    let asked = 0
    const { fix, started } = harness(async () => (asked++, { kind: 'infra', probability: 0.99 }))
    await fix.handle(watch(), status(), true)
    expect(started).toHaveLength(1)
    expect(asked).toBe(0)
  })

  it('fixes as before when TypeSafe fails or has no opinion', async () => {
    for (const classify of [async () => { throw new Error('down') }, async () => undefined, undefined]) {
      const { fix, started } = harness(classify)
      await fix.handle(watch(), status())
      expect(started).toHaveLength(1)
    }
  })

  it('does not ask again for a commit it already read', async () => {
    let asked = 0
    const { fix } = harness(async () => (asked++, { kind: 'code', probability: 0.9 }))
    await fix.handle(watch({ lastFailure: { sha: sha('a'), kind: 'code', probability: 0.9 } }), status())
    expect(asked).toBe(0)
  })
})
