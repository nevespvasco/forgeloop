import { isSettledRed, isStaleDescription, prKey, summariseChecks } from '@shared/ci-helpers'
import { CiWatchSchema, type CheckRun, type CiWatch, type CiWatchView, type PrRef, type PrStatus } from '@shared/ci'
import type { FactoryApi } from '@shared/api'

/**
 * In-memory pull request checks for `dev:ui`. Pull request 42 starts red, 50 starts running and turns green on the
 * next refresh, everything else is green. Nothing here touches a network; it exists so every screen and state of the
 * CI panel can be seen without a GitHub account.
 */

type CiApi = Pick<FactoryApi['integrations'], 'getPrStatus' | 'ciWatches' | 'watchPr' | 'updateWatch' | 'unwatchPr' | 'refreshWatch' | 'fixNow' | 'pushFix'>

const sha = (seed: string): string => (seed.repeat(40)).slice(0, 40)
const done = (name: string, conclusion: NonNullable<CheckRun['conclusion']>, id: number): CheckRun => ({ id, name, status: 'completed', conclusion, detailsUrl: `https://github.com/acme/api/actions/runs/1/job/${id}` })
const running = (name: string, id: number): CheckRun => ({ id, name, status: 'in_progress', conclusion: null })

export interface MockCiDeps {
  /** Throws a readable error when GitHub or "follow checks" is switched off. */
  requireWatching(): void
  /** Starts the fix run for a failing commit and returns its id (the mock engine plays it back). */
  startFix(ref: PrRef, report: string, factoryId?: string): string | Promise<string>
  /** The last description the user published for this pull request, to set the marker state. */
}

export function createMockCi(deps: MockCiDeps) {
  const watches = new Map<string, CiWatch>()
  const statuses = new Map<string, PrStatus>()
  const errors = new Map<string, string>()

  const base = (ref: PrRef): PrStatus => {
    const red = ref.number === 42
    const pending = ref.number === 50
    const checks = red ? [done('build (20)', 'failure', 11), done('lint', 'success', 12), done('e2e', 'success', 13)] : pending ? [done('lint', 'success', 12), running('build (20)', 11)] : [done('build (20)', 'success', 11), done('lint', 'success', 12)]
    return {
      ref, state: 'open', draft: false, headSha: sha(red ? 'a1b2c3d' : pending ? 'c3d4e5f' : 'e5f6a7b'), headRef: 'feat/rate-limit', headRepo: ref.repo, baseRef: 'main',
      ci: summariseChecks(checks), checks, hasAiSection: false, fetchedAt: Date.now()
    }
  }

  const statusOf = (ref: PrRef): PrStatus => {
    const key = prKey(ref)
    let status = statuses.get(key)
    if (!status) statuses.set(key, (status = base(ref)))
    return status
  }

  const view = (watch: CiWatch): CiWatchView => {
    const status = statusOf(watch.ref)
    const error = errors.get(prKey(watch.ref))
    return { watch: structuredClone(watch), status: structuredClone(status), ...(error ? { error } : {}), descriptionStale: isStaleDescription(status, watch.describedAtSha), nextPollAt: Date.now() + 60_000 }
  }

  const wait = <T>(value: T, ms = 120): Promise<T> => new Promise((resolve) => setTimeout(() => resolve(value), ms))
  const need = (ref: PrRef): CiWatch => {
    const watch = watches.get(prKey(ref))
    if (!watch) throw new Error('You are not following that pull request.')
    return watch
  }

  const report = (status: PrStatus): string =>
    `Fix the failing CI checks of this pull request.\n\nPull request: ${status.ref.repo}#${status.ref.number}\nCommit: ${status.headSha}\n\n## Failure logs\n\n### build (20) (failure)\n\`\`\`text\nFAIL src/middleware/rate-limit.test.ts\n  expected 429 but got 200\n\`\`\``

  const api: CiApi & { markDescribed(ref: PrRef): void; advance(ref: PrRef): void } = {
    getPrStatus: async (ref) => wait(structuredClone(statusOf(ref))),
    ciWatches: () => wait([...watches.values()].map(view), 40),
    watchPr: async (ref, options) => {
      deps.requireWatching()
      if (!watches.has(prKey(ref))) {
        const watch = CiWatchSchema.parse({ ref, autoFix: options?.autoFix ?? false, maxAttempts: options?.maxAttempts ?? 2, ...(options?.factoryId ? { factoryId: options.factoryId } : {}), addedAt: Date.now() })
        watches.set(prKey(ref), watch)
        const status = statusOf(ref)
        watches.set(prKey(ref), { ...watch, lastSha: status.headSha, lastCi: status.ci })
      }
      return wait(view(need(ref)), 300)
    },
    updateWatch: async (ref, patch) => {
      const current = need(ref)
      const next = { ...current, ...patch }
      watches.set(prKey(ref), next)
      return wait(view(next), 80)
    },
    unwatchPr: async (ref) => {
      watches.delete(prKey(ref))
      statuses.delete(prKey(ref))
      return wait(undefined, 60)
    },
    refreshWatch: async (ref) => {
      deps.requireWatching()
      need(ref)
      api.advance(ref)
      return wait(view(need(ref)), 400)
    },
    fixNow: async (ref) => {
      deps.requireWatching()
      const watch = need(ref)
      const status = statusOf(ref)
      if (!isSettledRed(status)) return wait({ skipped: 'The checks are not failing.' })
      if (watch.fixedShas.includes(status.headSha)) return wait({ skipped: 'This commit already has a fix run.' })
      if (watch.fixedShas.length >= watch.maxAttempts) return wait({ skipped: `Gave up after ${watch.maxAttempts} automatic fix attempts on this pull request. Raise the limit or fix it by hand.` })
      const runId = await deps.startFix(ref, report(status), watch.factoryId)
      watches.set(prKey(ref), { ...watch, fixedShas: [...watch.fixedShas, status.headSha], lastFixRunId: runId, lastSkip: undefined })
      return wait({ runId }, 300)
    },
    pushFix: async (runId) => wait({ remote: 'origin', branch: 'feat/rate-limit', repo: 'acme/api', sha: `${runId.replace(/\W/g, '').slice(-7).padEnd(7, '0')}0000000000000000000000000000000000`.slice(0, 40) }, 700),

    /** A description with an AI section was written for the current commit. */
    markDescribed(ref) {
      const status = statusOf(ref)
      statuses.set(prKey(ref), { ...status, hasAiSection: true, descriptionSha: status.headSha })
      const watch = watches.get(prKey(ref))
      if (watch) watches.set(prKey(ref), { ...watch, describedAtSha: status.headSha })
    },
    /** One poll later: a running pipeline finishes. */
    advance(ref) {
      const status = statusOf(ref)
      if (ref.number === 50 && status.ci === 'pending') {
        const checks = [done('lint', 'success', 12), done('build (20)', 'success', 11)]
        statuses.set(prKey(ref), { ...status, checks, ci: 'success', fetchedAt: Date.now() })
      } else if (ref.number !== 42) {
        // Any other pull request gets a new commit now and then, which makes a description written earlier out of date.
        statuses.set(prKey(ref), { ...status, headSha: sha(Math.random().toString(16).slice(2, 9).padEnd(7, '0')), fetchedAt: Date.now() })
      }
    }
  }
  return api
}
