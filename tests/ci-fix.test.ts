import { describe, expect, it } from 'vitest'
import type { CiWatch, PrRef, PrStatus } from '../src/shared/ci'
import { AppError } from '../src/core/errors'
import { ciFixRequestId, createCiFix, decideCiFix, type CiFixDeps, type CiFixRunRequest } from '../src/core/integrations/ci-fix'
import { CiWatcher, POLL_IDLE_MS, type CiWatcherDeps } from '../src/core/integrations/ci-watch'
import type { FailedCheckLog } from '../src/core/integrations/ci-logs'

const sha = (c: string) => c.repeat(40)
const REF: PrRef = { repo: 'acme/api', number: 7 }
const failed = { name: 'build', status: 'completed', conclusion: 'failure' } as const
const running = { name: 'e2e', status: 'in_progress', conclusion: null } as const
const ok = { name: 'lint', status: 'completed', conclusion: 'success' } as const

function status(over: Partial<PrStatus> = {}): PrStatus {
  const checks = over.checks ?? [failed, ok]
  return { ref: REF, state: 'open', draft: false, headSha: sha('a'), headRef: 'fix/x', headRepo: 'acme/api', baseRef: 'main', ci: 'failure', checks, hasAiSection: false, fetchedAt: 0, ...over }
}
const watch = (over: Partial<CiWatch> = {}): CiWatch => ({ ref: REF, autoFix: true, maxAttempts: 2, fixedShas: [], addedAt: 1, ...over })

function harness(over: Partial<CiFixDeps> & { enabled?: boolean } = {}) {
  const started: CiFixRunRequest[] = []
  let logFetches = 0
  const deps: CiFixDeps = {
    autoFixEnabled: async () => over.enabled ?? true,
    defaultFactoryId: async () => 'factory-ci-fix',
    fetchLogs: async (): Promise<FailedCheckLog[]> => {
      logFetches++
      return [{ check: failed, log: 'FAIL src/a.test.ts\nTOKEN=supersecretvalue\nghp_' + 'Q1w2E3r4T5'.repeat(4) }]
    },
    secrets: () => ['my-api-token-123'],
    startRun: async (request) => {
      started.push(request)
      return { runId: `run${started.length}` }
    },
    ...over
  }
  return { fix: createCiFix(deps), started, logFetches: () => logFetches }
}

describe('decideCiFix', () => {
  it('is off unless both the setting and the watch opt in', () => {
    expect(decideCiFix(watch(), status(), false).action).toBe('ignore')
    expect(decideCiFix(watch({ autoFix: false }), status(), true).action).toBe('ignore')
    expect(decideCiFix(watch(), status(), true).action).toBe('start')
  })
  it('a manual fix needs the setting but not the per-watch switch', () => {
    expect(decideCiFix(watch({ autoFix: false }), status(), true, true).action).toBe('start')
    expect(decideCiFix(watch({ autoFix: false }), status(), false, true).action).toBe('skip')
  })
  it('waits while checks run, ignores closed PRs and commits already handled', () => {
    expect(decideCiFix(watch(), status({ checks: [failed, running] }), true).action).toBe('wait')
    expect(decideCiFix(watch(), status({ state: 'merged' }), true).action).toBe('ignore')
    expect(decideCiFix(watch({ fixedShas: [sha('a')] }), status(), true).action).toBe('ignore')
  })
  it('does not try to patch what only a person can resolve', () => {
    const cancelled = status({ ci: 'failure', checks: [{ name: 'x', status: 'completed', conclusion: 'cancelled' }, failed] })
    expect(decideCiFix(watch(), cancelled, true).action).toBe('start')
    const none = status({ ci: 'failure', checks: [{ name: 'x', status: 'completed', conclusion: 'cancelled' }] })
    // ci is derived from checks in real life; if it were red with nothing fixable, say so.
    expect(decideCiFix(watch(), none, true)).toMatchObject({ action: 'skip', reason: expect.stringMatching(/need a person/) })
  })
})

describe('ciFixRequestId', () => {
  it('is a valid request id, one per pull request and commit', () => {
    const id = ciFixRequestId(REF, sha('a'))
    expect(id).toBe(`ci-fix:acme/api#7:${sha('a')}`)
    expect(id).toMatch(/^[\w.:#/@-]{1,100}$/)
    expect(id.endsWith(`:${sha('a')}`)).toBe(true)
    expect(id.startsWith('ci-fix:')).toBe(true)
    expect(ciFixRequestId(REF, sha('a'))).toBe(id)
    expect(ciFixRequestId({ repo: 'ACME/API', number: 7 }, sha('a'))).toBe(id)
    expect(ciFixRequestId(REF, sha('b'))).not.toBe(id)
    expect(ciFixRequestId({ repo: 'acme/api', number: 8 }, sha('a'))).not.toBe(id)
    expect(ciFixRequestId({ repo: 'a/b-1', number: 2 }, sha('a'))).not.toBe(ciFixRequestId({ repo: 'a/b', number: 12 }, sha('a')))
    const long = ciFixRequestId({ repo: 'x'.repeat(100) + '/' + 'y'.repeat(100), number: 2_000_000_000 }, sha('a'))
    expect(long.length).toBeLessThanOrEqual(100)
    expect(long).toMatch(/^[\w.:#/@-]{1,100}$/)
    expect(long).not.toBe(ciFixRequestId({ repo: 'x'.repeat(100) + '/' + 'z'.repeat(100), number: 2_000_000_000 }, sha('a')))
  })
})

describe('createCiFix', () => {
  it('starts one run per head commit with the scrubbed failure report as input', async () => {
    const h = harness()
    const outcome = await h.fix.handle(watch(), status())
    expect(h.started).toHaveLength(1)
    const request = h.started[0] as CiFixRunRequest
    expect(request).toMatchObject({ factoryId: 'factory-ci-fix', origin: REF, requestId: ciFixRequestId(REF, sha('a')) })
    expect(request.input).toContain('FAIL src/a.test.ts')
    expect(request.input).toContain('untrusted output')
    expect(request.input).not.toContain('supersecretvalue')
    expect(request.input).not.toMatch(/ghp_/)
    expect(outcome).toMatchObject({ fixedShas: [sha('a')], lastFixRunId: 'run1' })
  })

  it('the same commit never starts a second run, even when asked again', async () => {
    const h = harness()
    const first = (await h.fix.handle(watch(), status())) as { fixedShas: string[] }
    const again = await h.fix.handle(watch({ fixedShas: first.fixedShas }), status())
    expect(again).toBeUndefined()
    expect(h.started).toHaveLength(1)
    // If the bookkeeping was lost (a crash before saving), the run manager dedupes on the identical request id.
    await h.fix.handle(watch(), status())
    expect(h.started.map((s) => s.requestId)).toEqual([ciFixRequestId(REF, sha('a')), ciFixRequestId(REF, sha('a'))])
  })

  it('stops at the attempt cap and says why', async () => {
    const h = harness()
    let w = watch({ maxAttempts: 2 })
    for (const c of ['a', 'b']) {
      const out = (await h.fix.handle(w, status({ headSha: sha(c) }))) as { fixedShas: string[] }
      w = { ...w, fixedShas: out.fixedShas }
    }
    expect(h.started).toHaveLength(2)
    const third = await h.fix.handle(w, status({ headSha: sha('c') }))
    expect(h.started).toHaveLength(2)
    expect(third).toEqual({ lastSkip: expect.stringMatching(/Gave up after 2 automatic fix attempts/) })
    expect(h.logFetches()).toBe(2) // no logs downloaded for a run that will not happen
  })

  it('does nothing, and downloads nothing, while auto-fix is off', async () => {
    const h = harness({ enabled: false })
    expect(await h.fix.handle(watch(), status())).toBeUndefined()
    expect(h.started).toHaveLength(0)
    expect(h.logFetches()).toBe(0)
  })

  it('needs a factory to be chosen', async () => {
    const h = harness({ defaultFactoryId: async () => undefined })
    expect(await h.fix.handle(watch(), status())).toEqual({ lastSkip: expect.stringMatching(/Choose the workflow/) })
    expect(await h.fix.handle(watch({ factoryId: 'mine' }), status())).toMatchObject({ lastFixRunId: 'run1' })
    expect(h.started[0]?.factoryId).toBe('mine')
  })

  it('a refused start (daily budget) is reported and does not use up an attempt', async () => {
    const h = harness({
      startRun: async () => {
        throw new AppError("Today's estimated cost ($5.02) has reached the daily budget of $5.00.", 'config')
      }
    })
    const out = await h.fix.handle(watch(), status())
    expect(out).toEqual({ lastSkip: expect.stringMatching(/daily budget/) })
    expect(out).not.toHaveProperty('fixedShas')
  })

  it('lets the watcher retry transient failures, but reports permanent ones', async () => {
    const flaky = harness({ fetchLogs: async () => { throw new AppError('GitHub is unavailable', 'overloaded', { retryable: true }) } })
    await expect(flaky.fix.handle(watch(), status())).rejects.toThrow(/unavailable/)
    const gone = harness({ fetchLogs: async () => { throw new AppError('Logs expired', 'not-found') } })
    expect(await gone.fix.handle(watch(), status())).toEqual({ lastSkip: expect.stringMatching(/Could not read the failing logs: Logs expired/) })
  })

  it('works through the poller: one run per red commit, none for green, cap enforced', async () => {
    const h = harness()
    const store = new Map<string, CiWatch>([['k', watch()]])
    const clock = { now: 0 }
    const queue: PrStatus[] = []
    const deps: CiWatcherDeps = {
      enabled: async () => true,
      list: async () => [...store.values()],
      create: async (w) => void store.set('k', structuredClone(w)),
      update: async (_r, patch) => {
        const next = { ...(store.get('k') as CiWatch), ...patch }
        store.set('k', structuredClone(next))
        return next
      },
      remove: async () => void store.clear(),
      fetchStatus: async () => ({ notModified: false, status: queue.shift() as PrStatus }),
      onRed: h.fix.onRed,
      now: () => clock.now
    }
    const watcher = new CiWatcher(deps)
    const green = status({ ci: 'success', checks: [ok] })
    const sequence = [status(), status(), green, status({ headSha: sha('b') }), status({ headSha: sha('c') }), status({ headSha: sha('c') })]
    for (const s of sequence) {
      queue.push(s)
      await watcher.tick()
      clock.now += POLL_IDLE_MS
    }
    expect(h.started.map((s) => s.requestId)).toEqual([ciFixRequestId(REF, sha('a')), ciFixRequestId(REF, sha('b'))])
    expect(store.get('k')).toMatchObject({ fixedShas: [sha('a'), sha('b')], lastFixRunId: 'run2' })
    expect(store.get('k')?.lastSkip).toMatch(/Gave up after 2/)
  })
})
