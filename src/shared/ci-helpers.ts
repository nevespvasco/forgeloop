/**
 * The runtime helpers of the CI model that do not need Zod: the repository pattern, check verdicts, `prKey`.
 * `ci.ts` re-exports them; the renderer imports them from here so it does not load Zod for them.
 */
import type { CheckRun, CiState, PrRef, PrStatus } from './ci'

/** `owner/name`. No dots in the owner and no `.` or `..` as the name, so it can never form a path that escapes `/repos/…`. */
export const REPO_PATTERN = /^[A-Za-z0-9_-]{1,100}\/(?!\.{1,2}$)[A-Za-z0-9_.-]{1,100}$/

/** Conclusions a fix can address. `cancelled` and `action_required` need a person, not a patch. */
const RED: ReadonlySet<string> = new Set(['failure', 'timed_out', 'startup_failure'])
const SETTLED_OK: ReadonlySet<string> = new Set(['success', 'neutral', 'skipped'])

export const isFailedCheck = (check: CheckRun): boolean => check.status === 'completed' && check.conclusion !== null && RED.has(check.conclusion)

/**
 * Overall verdict for a set of checks. Any failed check makes it `failure` even while others still run (waiting would
 * only delay the fix). Otherwise anything unfinished, cancelled, stale or waiting for approval is `pending`.
 */
export function summariseChecks(checks: readonly CheckRun[]): CiState {
  if (checks.length === 0) return 'none'
  if (checks.some(isFailedCheck)) return 'failure'
  const allGreen = checks.every((c) => c.status === 'completed' && c.conclusion !== null && SETTLED_OK.has(c.conclusion))
  return allGreen ? 'success' : 'pending'
}

/**
 * Red, and nothing still running: every failing log is complete. Auto-fix waits for this, so one run sees all failures
 * of a commit; the UI shows `failure` earlier.
 */
export const isSettledRed = (status: Pick<PrStatus, 'ci' | 'checks'>): boolean =>
  status.ci === 'failure' && status.checks.every((c) => c.status === 'completed')

/** True when the PR has an AI section written for an older commit than the head. */
export const isStaleDescription = (status: Pick<PrStatus, 'hasAiSection' | 'descriptionSha' | 'headSha'>, storedSha?: string): boolean =>
  status.hasAiSection && (status.descriptionSha ?? storedSha) !== status.headSha

export const CI_FIX_MAX_ATTEMPTS = 5

export const prKey = (ref: PrRef): string => `${ref.repo.toLowerCase()}#${ref.number}`
