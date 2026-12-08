import { isSettledRed, isStaleDescription, prKey, PrRefSchema, type CiWatch, type CiWatchView, type PrRef, type PrStatus } from '@shared/ci'
import { AppError, errorMessage } from '../errors'

/**
 * Follows the pull requests the user chose to watch. There is no server, so no webhooks: like the scheduler
 * (ADR-0013) it polls while the app is open and does nothing otherwise.
 *
 *  - one pass every 30 s; each watch has its own due time (a running pipeline is looked at every minute, a settled one
 *    every five), doubling after a failed poll up to 15 minutes;
 *  - conditional requests: the status fetcher gets the ETag from the last answer, and HTTP 304 costs no rate limit;
 *  - nothing is fetched while the integration or the feature is switched off;
 *  - a closed or merged pull request leaves the list by itself.
 *
 * "What to do about a red build" is not decided here: `onRed` is a hook (see `ci-fix.ts`), so the poller stays a
 * small, fully testable state machine.
 */

export const CI_TICK_MS = 30_000
export const POLL_ACTIVE_MS = 60_000
export const POLL_IDLE_MS = 5 * 60_000
export const POLL_MAX_BACKOFF_MS = 15 * 60_000
export const MAX_WATCHES = 20

export type StatusFetch = { notModified: true } | { notModified: false; status: PrStatus; etag?: string }

/** What the red-build hook changed on the watch (merged into it and saved). Throw to have the poll retried. */
export type RedOutcome = Partial<Pick<CiWatch, 'fixedShas' | 'lastSkip' | 'lastFixRunId' | 'lastFailure'>>

type TimerHandle = unknown

export interface CiWatcherDeps {
  /** Integration on and the feature switched on in Settings. When false a pass does nothing, not even a network call. */
  enabled(): Promise<boolean>
  list(): Promise<CiWatch[]>
  create(watch: CiWatch): Promise<void>
  /** Applies `patch` to the stored watch atomically and returns it; undefined (and no write) when it was removed meanwhile. */
  update(ref: PrRef, patch: Partial<CiWatch>): Promise<CiWatch | undefined>
  remove(ref: PrRef): Promise<void>
  /**
   * One conditional GET of the PR and its checks. `previous` is the last answer (its ETag and status), so a fetcher can
   * answer `notModified` for HTTP 304, or rebuild a status from cached fields when only part of it changed.
   */
  fetchStatus(ref: PrRef, previous?: { etag?: string; status?: PrStatus }): Promise<StatusFetch>
  /** Called when a pull request is red, settled, and this commit has not been handled yet. */
  onRed?(watch: CiWatch, status: PrStatus): Promise<RedOutcome | void>
  /** A fresh status arrived (for the UI to refresh). */
  onChange?(view: CiWatchView): void
  activeMs?: number
  idleMs?: number
  now?: () => number
  setInterval?: (fn: () => void, ms: number) => TimerHandle
  clearInterval?: (handle: TimerHandle) => void
}

interface PollState {
  etag?: string
  status?: PrStatus
  error?: string
  failures: number
  nextAt: number
}

export class CiWatcher {
  private readonly states = new Map<string, PollState>()
  private readonly polls = new Map<string, Promise<void>>()
  private timer: TimerHandle | undefined
  private started = false
  private ticking: Promise<void> | undefined
  private readonly now: () => number

  constructor(private readonly deps: CiWatcherDeps) {
    this.now = deps.now ?? Date.now
  }

  start(): void {
    if (this.started) return
    this.started = true
    const set = this.deps.setInterval ?? ((fn, ms) => setInterval(fn, ms))
    this.timer = set(() => void this.tick(), CI_TICK_MS)
    ;(this.timer as { unref?: () => void } | undefined)?.unref?.()
    void this.tick()
  }

  stop(): void {
    this.started = false
    if (this.timer !== undefined) (this.deps.clearInterval ?? ((h) => clearInterval(h as NodeJS.Timeout)))(this.timer)
    this.timer = undefined
  }

  /** One pass over the watches that are due. Public so tests and `start` can drive it; overlapping calls share one pass. */
  tick(): Promise<void> {
    this.ticking ??= this.pass()
      .catch(() => undefined) // a broken store or network must never take the app down
      .finally(() => (this.ticking = undefined))
    return this.ticking
  }

  async list(): Promise<CiWatchView[]> {
    const watches = await this.deps.list()
    this.forget(watches)
    return watches.map((w) => this.view(w))
  }

  /** Start following a pull request. Idempotent: watching it twice keeps the first watch. Polls once straight away. */
  async add(rawRef: PrRef, options: Partial<Pick<CiWatch, 'autoFix' | 'factoryId' | 'maxAttempts'>> = {}): Promise<CiWatchView> {
    const parsed = PrRefSchema.safeParse(rawRef)
    if (!parsed.success) throw new AppError('That is not a valid pull request.', 'invalid')
    const ref = parsed.data
    const watches = await this.deps.list()
    const existing = watches.find((w) => prKey(w.ref) === prKey(ref))
    if (existing) return this.view(existing)
    if (watches.length >= MAX_WATCHES) throw new AppError(`You are already following ${MAX_WATCHES} pull requests. Stop following one first.`, 'invalid')
    const watch: CiWatch = { ref, autoFix: false, maxAttempts: 2, fixedShas: [], addedAt: this.now(), ...options }
    await this.deps.create(watch)
    await this.pollOne(watch)
    return this.view((await this.deps.list()).find((w) => prKey(w.ref) === prKey(ref)) ?? watch)
  }

  async update(rawRef: PrRef, patch: Partial<Pick<CiWatch, 'autoFix' | 'factoryId' | 'maxAttempts' | 'describedAtSha'>>): Promise<CiWatchView> {
    const ref = PrRefSchema.parse(rawRef)
    const next = await this.deps.update(ref, patch)
    if (!next) throw new AppError('You are not following that pull request.', 'not-found')
    return this.view(next)
  }

  async unwatch(rawRef: PrRef): Promise<void> {
    const ref = PrRefSchema.parse(rawRef)
    await this.deps.remove(ref)
    this.states.delete(prKey(ref))
  }

  /** Poll now, ignoring the schedule (the "Refresh" button). */
  async refresh(rawRef: PrRef): Promise<CiWatchView> {
    const ref = PrRefSchema.parse(rawRef)
    await this.ticking
    const watch = (await this.deps.list()).find((w) => prKey(w.ref) === prKey(ref))
    if (!watch) throw new AppError('You are not following that pull request.', 'not-found')
    await this.pollOne(watch)
    return this.view((await this.deps.list()).find((w) => prKey(w.ref) === prKey(ref)) ?? watch)
  }

  /* ------------------------------------------------------------------ */

  private async pass(): Promise<void> {
    if (!(await this.deps.enabled())) return
    const watches = await this.deps.list()
    this.forget(watches)
    for (const watch of watches) {
      const state = this.states.get(prKey(watch.ref))
      if (state && this.now() < state.nextAt) continue
      await this.pollOne(watch)
    }
  }

  private forget(watches: CiWatch[]): void {
    const live = new Set(watches.map((w) => prKey(w.ref)))
    for (const key of this.states.keys()) if (!live.has(key)) this.states.delete(key)
  }

  private view(watch: CiWatch): CiWatchView {
    const state = this.states.get(prKey(watch.ref))
    return {
      watch,
      ...(state?.status ? { status: state.status } : {}),
      ...(state?.error ? { error: state.error } : {}),
      descriptionStale: state?.status ? isStaleDescription(state.status, watch.describedAtSha) : false,
      ...(state ? { nextPollAt: state.nextAt } : {})
    }
  }

  private interval(status: PrStatus | undefined): number {
    const active = !status || status.ci === 'pending' || (status.ci === 'failure' && !isSettledRed(status))
    return active ? (this.deps.activeMs ?? POLL_ACTIVE_MS) : (this.deps.idleMs ?? POLL_IDLE_MS)
  }

  private backoff(failures: number, hard: boolean): number {
    if (hard) return POLL_MAX_BACKOFF_MS
    return Math.min(POLL_MAX_BACKOFF_MS, (this.deps.activeMs ?? POLL_ACTIVE_MS) * 2 ** failures)
  }

  /** Polls of one pull request never overlap (a timer tick and a manual refresh can coincide), and each starts from the stored watch. */
  private pollOne(seed: CiWatch): Promise<void> {
    const key = prKey(seed.ref)
    const run = (this.polls.get(key) ?? Promise.resolve())
      .catch(() => undefined)
      .then(async () => {
        const current = (await this.deps.list()).find((w) => prKey(w.ref) === key)
        if (current) await this.pollNow(current)
      })
    this.polls.set(key, run)
    return run.finally(() => {
      if (this.polls.get(key) === run) this.polls.delete(key)
    })
  }

  private async pollNow(watch: CiWatch): Promise<void> {
    const key = prKey(watch.ref)
    const state: PollState = this.states.get(key) ?? { failures: 0, nextAt: 0 }
    this.states.set(key, state)

    let result: StatusFetch
    try {
      result = await this.deps.fetchStatus(watch.ref, { ...(state.etag ? { etag: state.etag } : {}), ...(state.status ? { status: state.status } : {}) })
    } catch (error) {
      state.failures += 1
      state.error = errorMessage(error)
      // Auth and rate-limit problems will not fix themselves in a minute: go straight to the longest wait.
      const hard = error instanceof AppError && (error.code === 'auth' || error.code === 'rate-limit' || error.code === 'not-found')
      state.nextAt = this.now() + this.backoff(state.failures, hard)
      this.deps.onChange?.(this.view(watch))
      return
    }

    state.failures = 0
    delete state.error
    let status: PrStatus
    if (result.notModified) {
      if (!state.status) {
        // A 304 without a cached answer cannot be used: forget the ETag and ask again soon.
        delete state.etag
        state.nextAt = this.now() + (this.deps.activeMs ?? POLL_ACTIVE_MS)
        return
      }
      status = state.status
      state.nextAt = this.now() + this.interval(status)
      // Unchanged on GitHub's side, but a failed hook call last time still has to be retried.
      if (!(isSettledRed(status) && (watch.lastSha !== status.headSha || watch.lastCi !== status.ci))) return
    } else {
      status = result.status
      if (result.etag) state.etag = result.etag
      else delete state.etag
      state.status = status
      state.nextAt = this.now() + this.interval(status)
    }

    if (status.state !== 'open') {
      await this.deps.remove(watch.ref) // merged or closed: nothing left to follow
      this.deps.onChange?.(this.view(watch))
      this.states.delete(key)
      return
    }

    let patch: Partial<CiWatch> = { lastSha: status.headSha, lastCi: status.ci }
    const fresh = watch.lastSha !== status.headSha || watch.lastCi !== status.ci
    if (isSettledRed(status) && fresh) {
      let outcome: RedOutcome | void
      try {
        outcome = await this.deps.onRed?.(watch, status)
      } catch (error) {
        // Leave `lastCi` as it was so the next pass tries again (a transient failure while fetching logs, for example),
        // after the same back-off a failed poll gets.
        state.error = errorMessage(error)
        state.failures += 1
        state.nextAt = this.now() + this.backoff(state.failures, false)
        this.deps.onChange?.(this.view(watch))
        return
      }
      if (outcome) patch = { ...patch, ...outcome }
    } else if (status.ci === 'failure' && !isSettledRed(status)) {
      // Still running: report it, but handle it once every log is final.
      patch = {}
    }
    const changed = Object.entries(patch).some(([k, v]) => JSON.stringify((watch as unknown as Record<string, unknown>)[k]) !== JSON.stringify(v))
    const saved = changed ? await this.deps.update(watch.ref, patch) : watch
    this.deps.onChange?.(this.view(saved ?? watch))
  }
}
