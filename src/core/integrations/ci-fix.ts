import { createHash } from 'node:crypto'
import { isSettledRed, type CiWatch, type PrRef, type PrStatus } from '@shared/ci'
import { AppError, errorMessage } from '../errors'
import { failedChecks, renderCiFailureReport, type FailedCheckLog } from './ci-logs'
import { failureSuggestion, type FailureClassification } from './ci-classify'
import type { RedOutcome } from './ci-watch'

/**
 * What to do when a watched pull request turns red. This is policy only; starting a run, reading logs and the clock
 * are injected, so every rule below is covered by a test with fakes.
 *
 * The rules, in order (the first that applies wins):
 *   1. auto-fix is off in Settings (default) or for this pull request (default)  → do nothing;
 *   2. the pull request is not open, or a check is still running                  → wait;
 *   3. this head SHA already started a fix                                       → do nothing (idempotent);
 *   4. the pull request used up its attempts                                      → say so, start nothing;
 *   5. start ONE run from the `ci-fix` factory with `requestId = ci-fix:…:<headSha>`; the run manager refuses it when
 *      today's cost is over `dailyBudgetUsd`, and that refusal is shown, not retried in a loop.
 *
 * A fix run only ever PROPOSES a change: command steps keep their approval gate unless the factory is trusted
 * (ADR-0010) and files are applied, committed and pushed only after the user confirms each (ADR-0016).
 */

export interface CiFixRunRequest {
  factoryId: string
  /** The scrubbed failure report. Data for prompts; never a command. */
  input: string
  /** The pull request the run is about: it feeds `{{item}}` (description, diff) and is the default publish target. */
  origin: PrRef
  requestId: string
}

export interface CiFixDeps {
  /** Settings → Integrations → "Fix failing checks automatically". Default false. */
  autoFixEnabled(): Promise<boolean>
  /** The factory the fix runs use when the watch names none (Settings), if any. */
  defaultFactoryId(): Promise<string | undefined>
  /** Downloads the logs of the given failed checks. Must cap what it reads; this module scrubs and caps what it uses. */
  fetchLogs(status: PrStatus): Promise<FailedCheckLog[]>
  /** Literal secrets (the token) that must never reach a prompt. */
  secrets?(): string[]
  /** Optional (ADR-0068): reads the scrubbed report and says whether a re-run is likelier than a fix. Failure means "no opinion". */
  classify?(report: string): Promise<FailureClassification | undefined>
  /** Starts the run and returns its id. Rejects with a readable `AppError` when the budget or a rule forbids it. */
  startRun(request: CiFixRunRequest): Promise<{ runId: string }>
}

/**
 * `ci-fix:<repo>#<n>:<headSha>`, lower-cased because GitHub names are case-insensitive. `requestId` allows 100
 * characters and a repository name alone can take 201, so a name that does not fit is replaced by a short digest of
 * itself. Either way the id is a pure function of the pull request and the commit, which is what makes "one run per
 * commit" hold across restarts and retries.
 */
export function ciFixRequestId(ref: PrRef, headSha: string): string {
  const literal = `ci-fix:${ref.repo.toLowerCase()}#${ref.number}:${headSha}`
  if (literal.length <= 100) return literal
  const digest = createHash('sha256').update(`${ref.repo.toLowerCase()}#${ref.number}`).digest('hex').slice(0, 12)
  return `ci-fix:${digest}:${headSha}`
}

export type CiFixDecision =
  | { action: 'ignore' }
  | { action: 'wait' }
  | { action: 'skip'; reason: string }
  | { action: 'start' }

/** The pure part of the policy: should a run be started for this watch and status? */
export function decideCiFix(watch: CiWatch, status: PrStatus, enabled: boolean, manual = false): CiFixDecision {
  if (!enabled) return manual ? { action: 'skip', reason: 'Automatic fixing is switched off in Settings → Integrations.' } : { action: 'ignore' }
  if (!manual && !watch.autoFix) return { action: 'ignore' }
  if (status.state !== 'open') return { action: 'ignore' }
  if (!isSettledRed(status)) return { action: 'wait' }
  if (watch.fixedShas.includes(status.headSha)) return { action: 'ignore' }
  if (failedChecks(status).length === 0) return { action: 'skip', reason: 'The failing checks need a person (for example a cancelled run or an approval), not a code change.' }
  if (watch.fixedShas.length >= watch.maxAttempts)
    return { action: 'skip', reason: `Gave up after ${watch.maxAttempts} automatic fix attempt${watch.maxAttempts === 1 ? '' : 's'} on this pull request. Raise the limit or fix it by hand.` }
  return { action: 'start' }
}

export function createCiFix(deps: CiFixDeps) {
  /** The `onRed` hook for the watcher, and (with `manual`) the "Fix now" button. */
  async function handle(watch: CiWatch, status: PrStatus, manual = false): Promise<RedOutcome | void> {
    const decision = decideCiFix(watch, status, await deps.autoFixEnabled(), manual)
    if (decision.action === 'ignore' || decision.action === 'wait') return
    if (decision.action === 'skip') return { lastSkip: decision.reason }

    const factoryId = watch.factoryId ?? (await deps.defaultFactoryId())
    if (!factoryId) return { lastSkip: 'Choose the workflow that fixes failing checks (Settings → Integrations, or on the watch) before turning on automatic fixing.' }

    let logs: FailedCheckLog[]
    try {
      logs = await deps.fetchLogs(status)
    } catch (error) {
      // A network or rate-limit problem is worth another try on the next poll; anything else is reported.
      if (error instanceof AppError && error.retryable) throw error
      return { lastSkip: `Could not read the failing logs: ${errorMessage(error)}`.slice(0, 300) }
    }

    const input = renderCiFailureReport(status, logs, deps.secrets?.() ?? [])

    // A suggestion, never a decision: an automatic fix waits (no attempt used) when the failure looks like flakiness or
    // infrastructure, and the person can still press "Fix now". Any failure here just means the fix goes ahead as before.
    let failure = watch.lastFailure?.sha === status.headSha ? watch.lastFailure : undefined
    if (!failure && deps.classify && !manual) {
      try {
        const c = await deps.classify(input)
        if (c) failure = { sha: status.headSha, kind: c.kind, probability: c.probability }
      } catch {
        /* no opinion */
      }
    }
    if (failure && failure.kind !== 'code' && !manual) return { lastFailure: failure, lastSkip: failureSuggestion(failure) }

    const request: CiFixRunRequest = {
      factoryId,
      input,
      origin: status.ref,
      requestId: ciFixRequestId(status.ref, status.headSha)
    }
    try {
      const { runId } = await deps.startRun(request)
      // Counted only once a run exists, and keyed by SHA, so retrying the same commit can never use a second attempt.
      return { fixedShas: [...watch.fixedShas, status.headSha], lastFixRunId: runId, lastSkip: undefined, ...(failure ? { lastFailure: failure } : {}) }
    } catch (error) {
      if (error instanceof AppError && error.retryable) throw error
      return { lastSkip: errorMessage(error).slice(0, 300) }
    }
  }

  return { handle, onRed: (watch: CiWatch, status: PrStatus) => handle(watch, status, false) }
}
