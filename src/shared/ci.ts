/**
 * Pull request CI status, shared by core and the renderer (browser-safe, no Node imports).
 *
 * The schemas live here, and `domain.ts` re-exports them, so the persisted watch list and the bridge types stay one
 * source of truth while the integration code keeps its own diff small.
 */
import { z } from 'zod'

// Same setting as `domain.ts` (the renderer's CSP forbids eval); repeated because imports run before the module body.
z.config({ jitless: true })

/** `owner/name`. No dots in the owner and no `.` or `..` as the name, so it can never form a path that escapes `/repos/…`. */
export const REPO_PATTERN = /^[A-Za-z0-9_-]{1,100}\/(?!\.{1,2}$)[A-Za-z0-9_.-]{1,100}$/

/** A pull request, by repository and number. Validated again in core: the renderer is not trusted. */
export const PrRefSchema = z.object({
  repo: z.string().regex(REPO_PATTERN),
  number: z.number().int().positive().max(2_000_000_000)
})
export type PrRef = z.infer<typeof PrRefSchema>

/** A full git object id (SHA-1 or SHA-256). */
export const HeadShaSchema = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)

export const CheckStatusSchema = z.enum(['queued', 'in_progress', 'completed'])
export const CheckConclusionSchema = z.enum([
  'success',
  'failure',
  'neutral',
  'cancelled',
  'skipped',
  'timed_out',
  'action_required',
  'stale',
  'startup_failure'
])

/** One check run on the head commit. The name and URL come from GitHub: displayed as text, never executed. */
export const CheckRunSchema = z.object({
  /** GitHub's check run id; needed to find the job whose log explains a failure. */
  id: z.number().int().nonnegative().optional(),
  name: z.string().max(300),
  status: CheckStatusSchema,
  conclusion: CheckConclusionSchema.nullable(),
  detailsUrl: z.string().max(2000).optional()
})
export type CheckRun = z.infer<typeof CheckRunSchema>

export const CiStateSchema = z.enum(['success', 'failure', 'pending', 'none'])
export type CiState = z.infer<typeof CiStateSchema>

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

export const PrStatusSchema = z.object({
  ref: PrRefSchema,
  state: z.enum(['open', 'closed', 'merged']),
  draft: z.boolean().default(false),
  headSha: HeadShaSchema,
  /** Branch name of the PR head, and the repository that owns it (differs from `ref.repo` for forks). */
  headRef: z.string().max(250),
  headRepo: z.string().regex(REPO_PATTERN),
  baseRef: z.string().max(250),
  ci: CiStateSchema,
  checks: z.array(CheckRunSchema).max(200),
  /** The description holds an AI Factory section, and the commit it says it was written for (see `pr-description.ts`). */
  hasAiSection: z.boolean().default(false),
  descriptionSha: HeadShaSchema.optional(),
  fetchedAt: z.number()
})
export type PrStatus = z.infer<typeof PrStatusSchema>

/**
 * Red, and nothing still running: every failing log is complete. Auto-fix waits for this, so one run sees all failures
 * of a commit; the UI shows `failure` earlier.
 */
export const isSettledRed = (status: Pick<PrStatus, 'ci' | 'checks'>): boolean =>
  status.ci === 'failure' && status.checks.every((c) => c.status === 'completed')

/** True when the PR has an AI section written for an older commit than the head. */
export const isStaleDescription = (status: Pick<PrStatus, 'hasAiSection' | 'descriptionSha' | 'headSha'>, storedSha?: string): boolean =>
  status.hasAiSection && (status.descriptionSha ?? storedSha) !== status.headSha

/** Settings → Integrations → GitHub → "Pull request checks". Every switch is off by default. */
export const CiSettingsSchema = z.object({
  /** Follow the pull requests the user chose, polling GitHub while the app is open. */
  watch: z.boolean().default(false),
  /** Allow a watched pull request to start a fix run when its checks fail (still needs the per-watch switch). */
  autoFix: z.boolean().default(false),
  /** The factory that fixes failing checks; made from the "Fix failing CI" template. */
  factoryId: z.string().max(100).optional()
})
export type CiSettings = z.infer<typeof CiSettingsSchema>

export const CI_FIX_MAX_ATTEMPTS = 5

/** A pull request the user chose to follow. Persisted in `ci-watches.json`. */
export const CiWatchSchema = z.object({
  ref: PrRefSchema,
  /** Opt-in per PR, and only effective when auto-fix is also switched on in Settings. Off by default. */
  autoFix: z.boolean().default(false),
  /** Factory used for the fix run; must be chosen by the user, never inferred. */
  factoryId: z.string().max(100).optional(),
  /** Upper bound of fix runs started for this PR, over its whole life as a watch. */
  maxAttempts: z.number().int().min(1).max(CI_FIX_MAX_ATTEMPTS).default(2),
  /** Head SHAs a fix run was started for. Its length is the attempt count, and it makes a SHA fire at most once. */
  fixedShas: z.array(HeadShaSchema).max(CI_FIX_MAX_ATTEMPTS * 4).default([]),
  /** Last head SHA seen, and its verdict, so a restart does not re-announce old state. */
  lastSha: HeadShaSchema.optional(),
  lastCi: CiStateSchema.optional(),
  /** Head SHA the AI part of the description was last written for (also stored in the marker itself). */
  describedAtSha: HeadShaSchema.optional(),
  /** The most recent fix run started for this PR, so the UI can link to it. */
  lastFixRunId: z.string().max(100).optional(),
  /** Why the last auto-fix was skipped (budget, attempt cap, switched off…). Shown in the UI. */
  lastSkip: z.string().max(300).optional(),
  addedAt: z.number()
})
export type CiWatch = z.infer<typeof CiWatchSchema>

/** What the UI shows for a watched pull request. */
export interface CiWatchView {
  watch: CiWatch
  status?: PrStatus
  /** Set when the last poll failed; the watch is kept and retried with back-off. */
  error?: string
  /** The PR's description has an AI section written for an older commit than the current head. */
  descriptionStale: boolean
  nextPollAt?: number
}

export const prKey = (ref: PrRef): string => `${ref.repo.toLowerCase()}#${ref.number}`
