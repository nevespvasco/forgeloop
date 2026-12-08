/**
 * Pull request CI status, shared by core and the renderer (browser-safe, no Node imports).
 *
 * The schemas live here, and `domain.ts` re-exports them, so the persisted watch list and the bridge types stay one
 * source of truth while the integration code keeps its own diff small.
 */
import { z } from 'zod'
import { CI_FIX_MAX_ATTEMPTS, REPO_PATTERN } from './ci-helpers'
export * from './ci-helpers'

// Same setting as `domain.ts` (the renderer's CSP forbids eval); repeated because imports run before the module body.
z.config({ jitless: true })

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
  /** The description holds a Forgeloop section, and the commit it says it was written for (see `pr-description.ts`). */
  hasAiSection: z.boolean().default(false),
  descriptionSha: HeadShaSchema.optional(),
  fetchedAt: z.number()
})
export type PrStatus = z.infer<typeof PrStatusSchema>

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

/** What TypeSafe thinks a red build is (ADR-0068): a flaky check, an infrastructure problem, or something the code must fix. */
export const FailureKindSchema = z.enum(['flaky', 'infra', 'code'])
export type FailureKind = z.infer<typeof FailureKindSchema>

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
  /** What TypeSafe made of the failing logs of `sha`, when the user switched that on. A suggestion, never a decision. */
  lastFailure: z.object({ sha: HeadShaSchema, kind: FailureKindSchema, probability: z.number().min(0).max(1) }).optional(),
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

