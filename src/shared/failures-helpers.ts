import { UNJUDGED_ERROR_PREFIX } from './autopilot-helpers'
import { extractArtifacts } from './artifacts'
import { VERIFICATION_LABEL, isDocsPath, parseVerificationVerdict, type VerificationCategory } from './verification'
import type { FailureCandidate, FailureKind, FailureRecord, Run, StepRun } from './domain'

/**
 * The failure ledger's pure rules (ADR-0118): what a failed run turns into, how failures group, and when a repeat is worth a note.
 * Zod-free so the renderer can use it. Everything here is built from what the engine recorded; the message is the engine's own
 * error text, scrubbed and capped by the caller that stores it, and it is never used as a command or a template.
 */

export const FAILURE_KINDS = ['step-failed', 'budget', 'verification-stalled', 'verification-failed', 'verification-unjudged', 'blocked', 'cancelled', 'interrupted'] as const

/** The same signature this many times (counting runs) is worth proposing a note for. */
export const FAILURE_PATTERN_THRESHOLD = 3
/** Characters of an error kept in a record. */
export const FAILURE_MESSAGE_CHARS = 500
/** Records kept per project; resolved and oldest ones go first. */
export const FAILURES_PER_PROJECT = 500

const VERIFICATION_PREFIX = 'Verification did not pass'

export const FAILURE_KIND_LABEL: Record<FailureKind, string> = {
  'step-failed': 'A step failed',
  budget: 'A budget stopped the run',
  'verification-stalled': 'Verification stopped going anywhere',
  'verification-failed': 'Verification did not pass',
  'verification-unjudged': 'A reviewer gave no usable answer',
  blocked: 'A task was blocked',
  cancelled: 'Cancelled',
  interrupted: 'The app closed during the run'
}

/** Numbers, ids, paths and quoted text out, so the same failure written slightly differently groups together. */
export function normaliseFailureMessage(message: string): string {
  return message
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, '<url>')
    .replace(/(?:[a-z]:)?[\\/][^\s'"`)]+/g, '<path>')
    .replace(/\b(?:run|step|mem|fac|prj)_[a-z0-9]+\b/g, '<id>')
    .replace(/\b[0-9a-f]{7,40}\b/g, '<hash>')
    .replace(/\d+/g, '<n>')
    .replace(/["'`][^"'`]{0,80}["'`]/g, '<text>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160)
}

/** `kind` + the step (without its loop round) + the normalised message. */
export function failureSignature(kind: FailureKind, stepId: string | undefined, message: string): string {
  return `${kind}|${stepId ?? '-'}|${normaliseFailureMessage(message)}`
}

export function classifyRunError(status: Run['status'], error: string | undefined): FailureKind {
  if (status === 'cancelled') return 'cancelled'
  const text = error ?? ''
  if (/^Interrupted:/.test(text)) return 'interrupted'
  if (/budget exceeded|daily .*limit|limit .*reached/i.test(text)) return 'budget'
  // The stall message starts like any verification failure, so it is told apart first.
  if (/so the loop stopped after/i.test(text)) return 'verification-stalled'
  // A reviewer that said nothing is told apart from code that failed review (ADR-0122): the fix for one is the reviewer, for the other the code.
  if (text.startsWith(UNJUDGED_ERROR_PREFIX)) return 'verification-unjudged'
  if (text.startsWith(VERIFICATION_PREFIX)) return 'verification-failed'
  return 'step-failed'
}

/** Loop rounds and group children are flat in `stepRuns` (paths like `loop#2/step`), so the last failed one is the one that stopped the run. */
function failingStep(stepRuns: readonly StepRun[]): StepRun | undefined {
  return [...stepRuns].reverse().find((step) => step.status === 'failed')
}

/**
 * What a finished run tells the ledger, or nothing when it succeeded. A run the person cancelled is kept too (it is the only trace of
 * why a task was dropped) but is never counted toward a pattern.
 */
export function failureFromRun(run: Pick<Run, 'id' | 'factoryId' | 'status' | 'error' | 'stepRuns' | 'finishedAt' | 'startedAt'> & Partial<Pick<Run, 'factory'>>, projectId: string | undefined): FailureCandidate | undefined {
  if (run.status !== 'failed' && run.status !== 'cancelled') return undefined
  const kind = classifyRunError(run.status, run.error)
  const step = failingStep(run.stepRuns)
  const message = (run.error ?? step?.error ?? (kind === 'cancelled' ? 'Cancelled by the user.' : 'The run failed.')).trim()
  const explanation = kind === 'verification-failed' || kind === 'verification-stalled' || kind === 'cancelled' ? explainVerificationFailure(run) : undefined
  return {
    at: run.finishedAt ?? run.startedAt,
    ...(projectId ? { projectId } : {}),
    factoryId: run.factoryId,
    runId: run.id,
    ...(step ? { stepPath: step.path, stepId: step.stepId, stepTitle: step.title } : {}),
    kind,
    message,
    ...(explanation ? { explanation } : {})
  }
}

export interface FailurePattern {
  signature: string
  kind: FailureKind
  stepTitle?: string
  /** Distinct runs that failed this way. */
  runs: string[]
  /** The most recent message. */
  message: string
  lastAt: number
  resolved: boolean
}

/** Groups unresolved failures by signature and returns the ones that repeated enough to be worth a note. Cancellations never count. */
export function failurePatterns(records: readonly FailureRecord[], threshold = FAILURE_PATTERN_THRESHOLD): FailurePattern[] {
  const groups = new Map<string, FailurePattern>()
  for (const record of records) {
    if (record.kind === 'cancelled' || record.kind === 'interrupted') continue
    const group = groups.get(record.signature) ?? { signature: record.signature, kind: record.kind, stepTitle: record.stepTitle, runs: [], message: record.message, lastAt: 0, resolved: true }
    if (!group.runs.includes(record.runId)) group.runs.push(record.runId)
    if (record.at >= group.lastAt) {
      group.lastAt = record.at
      group.message = record.message
      group.stepTitle = record.stepTitle ?? group.stepTitle
    }
    if (!record.resolution) group.resolved = false
    groups.set(record.signature, group)
  }
  return [...groups.values()].filter((g) => g.runs.length >= threshold && !g.resolved).sort((a, b) => b.runs.length - a.runs.length || b.lastAt - a.lastAt)
}

/**
 * The note proposed for a repeating failure. Fixed wording around the kind, the step's title and the count: no model text, so there is
 * nothing hostile in it. A person reads it and decides whether to keep it.
 */
export function noteForPattern(pattern: FailurePattern): { title: string; text: string } {
  const step = pattern.stepTitle ? ` at "${pattern.stepTitle.replace(/["\n\r]/g, ' ').slice(0, 80)}"` : ''
  return {
    title: `Repeated failure${step}`.slice(0, 120),
    text: `${FAILURE_KIND_LABEL[pattern.kind]}${step} in ${pattern.runs.length} runs. Look at what failed before starting this again; do not repeat the same approach without changing something.`
  }
}

/** Resolved failures and the oldest go first when a project has more than `max`. */
export function trimFailures<T extends Pick<FailureRecord, 'at' | 'resolution'>>(records: readonly T[], max = FAILURES_PER_PROJECT): T[] {
  if (records.length <= max) return [...records]
  const keep = [...records].sort((a, b) => Number(Boolean(a.resolution)) - Number(Boolean(b.resolution)) || b.at - a.at)
  return keep.slice(0, max).sort((a, b) => b.at - a.at)
}

const ROUND_STEP = /^[^#/]+#(\d+)\/(.+)$/

/**
 * Why a verification loop went nowhere, in plain words, from what the run recorded: no model, no guessing about the code. It names the
 * files the fix steps wrote (a task that asks for a concept ends up as a long document that reviewers keep finding things in), how
 * the failing checks changed from round to round, and how many rounds there were. Undefined when the run has too little to say.
 */
export function explainVerificationFailure(run: Pick<Run, 'stepRuns'> & Partial<Pick<Run, 'factory'>>): string | undefined {
  const categoryOf = new Map<string, VerificationCategory>()
  const walk = (steps: readonly { id: string; verifies?: VerificationCategory; steps?: readonly unknown[] }[] | undefined): void => {
    for (const step of steps ?? []) {
      if (step.verifies) categoryOf.set(step.id, step.verifies)
      walk(step.steps as typeof steps)
    }
  }
  walk(run.factory?.steps as Parameters<typeof walk>[0])
  const failingByRound = new Map<number, Set<VerificationCategory>>()
  const written = new Map<string, number>()
  for (const step of run.stepRuns) {
    const m = ROUND_STEP.exec(step.path)
    if (!m) continue
    const round = Number(m[1])
    const id = step.stepId
    if (id === 'fixes' && step.status === 'succeeded') {
      for (const a of extractArtifacts(step.output)) written.set(a.file, Math.max(written.get(a.file) ?? 0, a.content.length))
      continue
    }
    const category = categoryOf.get(id)
    if (!category || step.kind !== 'review' || step.status !== 'succeeded') continue
    const verdict = parseVerificationVerdict(step.output, category)
    if (verdict.verdict !== 'fail') continue
    failingByRound.set(round, (failingByRound.get(round) ?? new Set()).add(category))
  }
  const rounds = [...failingByRound.keys()].sort((a, b) => a - b)
  if (rounds.length < 2) return undefined
  const files = [...written.entries()]
  const docsOnly = files.length > 0 && files.every(([file]) => isDocsPath(file))
  const everyRound = [...(failingByRound.get(rounds[0] as number) ?? [])].filter((c) => rounds.every((r) => failingByRound.get(r)?.has(c)))
  const names = (set: Iterable<VerificationCategory>): string => [...set].map((c) => VERIFICATION_LABEL[c]).join(', ')
  const all = new Set<VerificationCategory>(rounds.flatMap((r) => [...(failingByRound.get(r) ?? [])]))
  const parts: string[] = [`${rounds.length} rounds had something failing (${names(all)}).`]
  if (docsOnly) {
    const [largest] = [...files].sort((a, b) => b[1] - a[1])
    const kb = largest ? Math.max(1, Math.round(largest[1] / 1024)) : 0
    parts.push(`The fix steps only wrote documentation (${files.length === 1 ? files[0]?.[0] : `${files.length} files`}${kb > 0 ? `, about ${kb} KB` : ''}), so this looks like a task that asks for a concept or a design being checked like code. Reviewers find a new point in a long document every round.`)
  }
  if (everyRound.length === 0) parts.push('No single check failed in every round: each round the reviewers raised something different, so no one defect explains it. Read the last round’s findings: they may still be real.')
  else parts.push(`${names(everyRound)} failed in every round, which points to one real problem the fixes did not remove.`)
  return parts.join(' ')
}

/** The same verification failure resumed this many times (counting the one about to start) is worth a warning. */
export const RESUME_WARN_AT = 3

/**
 * A warning for a person about to resume a run whose chain of earlier runs failed the same way again and again. Every Resume starts with
 * a fresh round budget and a fresh stall history (ADR-0113), so a loop that goes nowhere never reaches a limit by itself. `chain` is the
 * run being resumed first, then the run it was resumed from, and so on; cancelled runs are skipped (a person stopping a run says nothing
 * about how it failed). It only warns, and never stops anything. Undefined below the threshold or when the failure was not a verification one.
 */
export function repeatedResumeWarning(chain: readonly Pick<Run, 'status' | 'error'>[]): string | undefined {
  const failed = chain.filter((r) => r.status === 'failed')
  const kindOf = (r: Pick<Run, 'status' | 'error'>): FailureKind => classifyRunError(r.status, r.error)
  const [latest] = failed
  if (!latest || (kindOf(latest) !== 'verification-failed' && kindOf(latest) !== 'verification-stalled')) return undefined
  const mine = failureSignature(kindOf(latest), 'verify', latest.error ?? '')
  let same = 0
  for (const r of failed) {
    if (failureSignature(kindOf(r), 'verify', r.error ?? '') !== mine) break
    same++
  }
  // The resume about to start is one more attempt.
  if (same + 1 < RESUME_WARN_AT) return undefined
  return `This is attempt ${same + 1} on the same verification failure (${(latest.error ?? '').replace(/^Verification did not pass:\s*/, '').slice(0, 160)}). Every Resume starts with a fresh round budget, so a loop that goes nowhere never reaches a limit by itself. Read the findings, or change the task, before resuming again.`
}
