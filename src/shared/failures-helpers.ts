import { UNJUDGED_ERROR_PREFIX } from './autopilot-helpers'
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
  if (/did not go down, so the loop stopped/i.test(text)) return 'verification-stalled'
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
export function failureFromRun(run: Pick<Run, 'id' | 'factoryId' | 'status' | 'error' | 'stepRuns' | 'finishedAt' | 'startedAt'>, projectId: string | undefined): FailureCandidate | undefined {
  if (run.status !== 'failed' && run.status !== 'cancelled') return undefined
  const kind = classifyRunError(run.status, run.error)
  const step = failingStep(run.stepRuns)
  const message = (run.error ?? step?.error ?? (kind === 'cancelled' ? 'Cancelled by the user.' : 'The run failed.')).trim()
  return {
    at: run.finishedAt ?? run.startedAt,
    ...(projectId ? { projectId } : {}),
    factoryId: run.factoryId,
    runId: run.id,
    ...(step ? { stepPath: step.path, stepId: step.stepId, stepTitle: step.title } : {}),
    kind,
    message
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
