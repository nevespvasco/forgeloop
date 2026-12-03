import { describe, expect, it } from 'vitest'
import type { CheckRun, CiWatch, CiWatchView, PrRef, PrStatus } from '../src/shared/ci'
import { CI_TICK_MS, CiWatcher, MAX_WATCHES, POLL_ACTIVE_MS, POLL_IDLE_MS, POLL_MAX_BACKOFF_MS, type CiWatcherDeps, type StatusFetch } from '../src/core/integrations/ci-watch'
import { AppError } from '../src/core/errors'
import { summariseChecks } from '../src/shared/ci'

const sha = (c: string) => c.repeat(40)
const REF: PrRef = { repo: 'acme/api', number: 7 }
const key = (r: PrRef) => `${r.repo}#${r.number}`

export function check(name: string, conclusion: CheckRun['conclusion'], status: CheckRun['status'] = 'completed'): CheckRun {
  return { name, status, conclusion }
}

export function statusOf(checks: CheckRun[], over: Partial<PrStatus> = {}): PrStatus {
  return {
    ref: REF, state: 'open', draft: false, headSha: sha('a'), headRef: 'feature/x', headRepo: 'acme/api', baseRef: 'main',
    ci: summariseChecks(checks), checks, hasAiSection: false, fetchedAt: 0, ...over
  }
}

function setup(options: { enabled?: boolean; watches?: CiWatch[] } = {}) {
  const clock = { now: 1_000_000 }
  const store = new Map<string, CiWatch>((options.watches ?? []).map((w) => [key(w.ref), w]))
  const state = { enabled: options.enabled ?? true }
  const fetches: { ref: PrRef; etag?: string }[] = []
  const changes: CiWatchView[] = []
  const reds: { watch: CiWatch; status: PrStatus }[] = []
  const timers: { fn: () => void; ms: number; cleared: boolean }[] = []
  const script: { next: (() => StatusFetch | Promise<StatusFetch>)[]; red?: (w: CiWatch, s: PrStatus) => Promise<unknown> } = { next: [] }
  const deps: CiWatcherDeps = {
    enabled: async () => state.enabled,
    list: async () => [...store.values()],
    create: async (w) => void store.set(key(w.ref), structuredClone(w)),
    update: async (r, patch) => {
      const cur = store.get(key(r))
      if (!cur) return undefined
      const next = { ...cur, ...patch }
      store.set(key(r), structuredClone(next))
      return next
    },
    remove: async (r) => void store.delete(key(r)),
    fetchStatus: async (ref, previous) => {
      fetches.push({ ref, ...(previous?.etag ? { etag: previous.etag } : {}) })
      const step = script.next.shift()
      if (!step) throw new Error('unexpected fetch')
      return step()
    },
    onRed: async (w, s) => {
      reds.push({ watch: w, status: s })
      return script.red?.(w, s) as never
    },
    onChange: (v) => void changes.push(v),
    now: () => clock.now,
    setInterval: (fn, ms) => {
      const t = { fn, ms, cleared: false }
      timers.push(t)
      return t
    },
    clearInterval: (h) => void ((h as { cleared: boolean }).cleared = true)
  }
  const watcher = new CiWatcher(deps)
  const reply = (status: PrStatus, etag?: string): StatusFetch => ({ notModified: false, status, ...(etag ? { etag } : {}) })
  const watch = (over: Partial<CiWatch> = {}): CiWatch => ({ ref: REF, autoFix: false, maxAttempts: 2, fixedShas: [], addedAt: 1, ...over })
  return { watcher, store, state, clock, fetches, changes, reds, timers, script, reply, watch }
}

const RED = [check('build', 'failure'), check('lint', 'success')]
const GREEN = [check('build', 'success')]
const RUNNING = [check('build', null, 'in_progress')]

describe('CiWatcher polling', () => {
  it('does nothing, and makes no request, while the feature or integration is switched off', async () => {
    const t = setup({ enabled: false, watches: [setup().watch()] })
    await t.watcher.tick()
    expect(t.fetches).toHaveLength(0)
    t.state.enabled = true
    t.script.next.push(() => t.reply(statusOf(GREEN)))
    await t.watcher.tick()
    expect(t.fetches).toHaveLength(1)
  })

  it('polls a running pipeline every minute and a settled one every five', async () => {
    const t = setup({ watches: [setup().watch()] })
    t.script.next.push(() => t.reply(statusOf(RUNNING), '"e1"'))
    await t.watcher.tick()
    t.clock.now += POLL_ACTIVE_MS - 1
    await t.watcher.tick()
    expect(t.fetches).toHaveLength(1) // not due yet
    t.clock.now += 1
    t.script.next.push(() => t.reply(statusOf(GREEN), '"e2"'))
    await t.watcher.tick()
    expect(t.fetches).toHaveLength(2)
    t.clock.now += POLL_IDLE_MS - 1
    await t.watcher.tick()
    expect(t.fetches).toHaveLength(2)
    t.clock.now += 1
    t.script.next.push(() => ({ notModified: true }))
    await t.watcher.tick()
    expect(t.fetches).toHaveLength(3)
  })

  it('sends the ETag of the last answer, and a 304 changes nothing', async () => {
    const t = setup({ watches: [setup().watch()] })
    t.script.next.push(() => t.reply(statusOf(GREEN), '"abc"'))
    await t.watcher.tick()
    const before = t.changes.length
    t.clock.now += POLL_IDLE_MS
    t.script.next.push(() => ({ notModified: true }))
    await t.watcher.tick()
    expect(t.fetches.map((f) => f.etag)).toEqual([undefined, '"abc"'])
    expect(t.changes).toHaveLength(before)
    expect((await t.watcher.list())[0]?.status?.ci).toBe('success')
  })

  it('backs off after errors, resets after a success, and waits longest for auth and rate limits', async () => {
    const t = setup({ watches: [setup().watch()] })
    t.script.next.push(() => Promise.reject(new AppError('GitHub is unavailable', 'overloaded', { retryable: true })))
    await t.watcher.tick()
    expect((await t.watcher.list())[0]?.error).toMatch(/unavailable/)
    expect((await t.watcher.list())[0]?.nextPollAt).toBe(t.clock.now + POLL_ACTIVE_MS * 2)
    t.clock.now += POLL_ACTIVE_MS * 2
    t.script.next.push(() => Promise.reject(new AppError('GitHub is unavailable', 'overloaded', { retryable: true })))
    await t.watcher.tick()
    expect((await t.watcher.list())[0]?.nextPollAt).toBe(t.clock.now + POLL_ACTIVE_MS * 4)
    t.clock.now += POLL_ACTIVE_MS * 4
    t.script.next.push(() => t.reply(statusOf(GREEN)))
    await t.watcher.tick()
    expect((await t.watcher.list())[0]?.error).toBeUndefined()
    t.clock.now += POLL_IDLE_MS
    t.script.next.push(() => Promise.reject(new AppError('rate limit reached', 'rate-limit', { retryable: true })))
    await t.watcher.tick()
    expect((await t.watcher.list())[0]?.nextPollAt).toBe(t.clock.now + POLL_MAX_BACKOFF_MS)
  })

  it('stops following a pull request once it is merged or closed', async () => {
    const t = setup({ watches: [setup().watch()] })
    t.script.next.push(() => t.reply(statusOf(GREEN, { state: 'merged' })))
    await t.watcher.tick()
    expect(t.store.size).toBe(0)
    expect(await t.watcher.list()).toEqual([])
  })

  it('shares one pass between overlapping ticks', async () => {
    const t = setup({ watches: [setup().watch()] })
    let release!: () => void
    t.script.next.push(() => new Promise<StatusFetch>((resolve) => (release = () => resolve(t.reply(statusOf(GREEN))))))
    const a = t.watcher.tick()
    const b = t.watcher.tick()
    await new Promise((r) => setTimeout(r, 5))
    release()
    await Promise.all([a, b])
    expect(t.fetches).toHaveLength(1)
  })

  it('start() polls straight away and every 30 seconds; stop() clears the timer', async () => {
    const t = setup({ watches: [setup().watch()] })
    t.script.next.push(() => t.reply(statusOf(GREEN)))
    t.watcher.start()
    t.watcher.start()
    expect(t.timers).toHaveLength(1)
    expect(t.timers[0]?.ms).toBe(CI_TICK_MS)
    await t.watcher.tick()
    expect(t.fetches).toHaveLength(1)
    t.watcher.stop()
    expect(t.timers[0]?.cleared).toBe(true)
  })

  it('reports a stale description from the marker sha or the stored sha', async () => {
    const t = setup({ watches: [setup().watch({ describedAtSha: sha('b') })] })
    t.script.next.push(() => t.reply(statusOf(GREEN, { hasAiSection: true })))
    await t.watcher.tick()
    expect((await t.watcher.list())[0]?.descriptionStale).toBe(true)
    await t.watcher.update(REF, { describedAtSha: sha('a') })
    expect((await t.watcher.list())[0]?.descriptionStale).toBe(false)
  })
})

describe('CiWatcher red builds', () => {
  it('fires onRed once per head commit, not on every poll', async () => {
    const t = setup({ watches: [setup().watch()] })
    t.script.next.push(() => t.reply(statusOf(RED)))
    await t.watcher.tick()
    expect(t.reds).toHaveLength(1)
    for (let i = 0; i < 3; i++) {
      t.clock.now += POLL_IDLE_MS
      t.script.next.push(() => t.reply(statusOf(RED)))
      await t.watcher.tick()
    }
    expect(t.reds).toHaveLength(1)
    // A new commit that is red again is a new event.
    t.clock.now += POLL_IDLE_MS
    t.script.next.push(() => t.reply(statusOf(RED, { headSha: sha('b') })))
    await t.watcher.tick()
    expect(t.reds).toHaveLength(2)
    expect(t.reds[1]?.status.headSha).toBe(sha('b'))
  })

  it('does not repeat after a restart: the last seen state is persisted', async () => {
    const t = setup({ watches: [setup().watch()] })
    t.script.next.push(() => t.reply(statusOf(RED)))
    await t.watcher.tick()
    expect(t.store.get(key(REF))).toMatchObject({ lastSha: sha('a'), lastCi: 'failure' })
    // A new watcher over the same store (the app restarted).
    const again = new CiWatcher({ ...(t.watcher as unknown as { deps: CiWatcherDeps }).deps })
    t.script.next.push(() => t.reply(statusOf(RED)))
    await again.tick()
    expect(t.reds).toHaveLength(1)
  })

  it('waits until nothing is running, so the fix sees every failure', async () => {
    const t = setup({ watches: [setup().watch()] })
    const partial = [check('build', 'failure'), check('e2e', null, 'in_progress')]
    t.script.next.push(() => t.reply(statusOf(partial)))
    await t.watcher.tick()
    expect(t.reds).toHaveLength(0)
    expect((await t.watcher.list())[0]?.status?.ci).toBe('failure')
    t.clock.now += POLL_ACTIVE_MS // an unsettled red is still looked at every minute
    t.script.next.push(() => t.reply(statusOf([check('build', 'failure'), check('e2e', 'failure')])))
    await t.watcher.tick()
    expect(t.reds).toHaveLength(1)
  })

  it('never polls the same pull request twice at once, and handles a red commit once', async () => {
    const t = setup({ watches: [setup().watch()] })
    let inFlight = 0
    let peak = 0
    t.script.next.push(
      async () => {
        peak = Math.max(peak, ++inFlight)
        await new Promise((r) => setTimeout(r, 10))
        inFlight--
        return t.reply(statusOf(RED))
      },
      async () => {
        peak = Math.max(peak, ++inFlight)
        inFlight--
        return t.reply(statusOf(RED))
      }
    )
    await Promise.all([t.watcher.refresh(REF), t.watcher.refresh(REF)])
    expect(peak).toBe(1)
    expect(t.fetches).toHaveLength(2)
    expect(t.reds).toHaveLength(1)
  })

  it('retries on the next poll when the hook throws, and saves the outcome when it succeeds', async () => {
    const t = setup({ watches: [setup().watch()] })
    let calls = 0
    t.script.red = async () => {
      if (++calls === 1) throw new AppError('network', 'network', { retryable: true })
      return { fixedShas: [sha('a')], lastFixRunId: 'run1' }
    }
    t.script.next.push(() => t.reply(statusOf(RED)))
    await t.watcher.tick()
    expect(t.store.get(key(REF))?.lastCi).toBeUndefined()
    expect((await t.watcher.list())[0]?.error).toBe('network')
    t.clock.now += POLL_ACTIVE_MS * 2
    // GitHub says "unchanged" (304), yet the red build has still not been handled: it is retried from the cached status.
    t.script.next.push(() => ({ notModified: true }))
    await t.watcher.tick()
    expect(t.reds).toHaveLength(2)
    expect(t.store.get(key(REF))).toMatchObject({ fixedShas: [sha('a')], lastFixRunId: 'run1', lastCi: 'failure' })
  })
})

describe('CiWatcher watch list', () => {
  it('add() validates, is idempotent, polls once, and is capped', async () => {
    const t = setup()
    t.script.next.push(() => t.reply(statusOf(GREEN)))
    const first = await t.watcher.add(REF)
    expect(first.status?.ci).toBe('success')
    expect(first.watch).toMatchObject({ autoFix: false, maxAttempts: 2, fixedShas: [] })
    const second = await t.watcher.add({ repo: 'ACME/api', number: 7 })
    expect(t.store.size).toBe(1)
    expect(second.watch.ref).toEqual(REF)
    await expect(t.watcher.add({ repo: 'not a repo', number: 1 })).rejects.toThrow(/not a valid pull request/)
    await expect(t.watcher.add({ repo: 'acme/api', number: 0 })).rejects.toThrow(/not a valid/)
    for (const repo of ['a.b/api', 'acme/..', 'acme/.', '../x', 'acme/api/extra']) await expect(t.watcher.add({ repo, number: 1 })).rejects.toThrow(/not a valid pull request/)
    for (let i = 0; i < MAX_WATCHES; i++) t.store.set(`x#${i}`, setup().watch({ ref: { repo: 'o/r', number: i + 100 } }))
    await expect(t.watcher.add({ repo: 'acme/api', number: 99 })).rejects.toThrow(/already following/)
  })

  it('unwatch() forgets the watch and its ETag; refresh() polls now', async () => {
    const t = setup({ watches: [setup().watch()] })
    t.script.next.push(() => t.reply(statusOf(GREEN), '"v1"'))
    await t.watcher.tick()
    t.script.next.push(() => t.reply(statusOf(GREEN), '"v2"'))
    await t.watcher.refresh(REF) // not due, but asked for
    expect(t.fetches[1]?.etag).toBe('"v1"')
    await t.watcher.unwatch(REF)
    expect(t.store.size).toBe(0)
    await expect(t.watcher.refresh(REF)).rejects.toThrow(/not following/)
  })
})
