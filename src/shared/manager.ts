import type { FailureRecord, ManagerDiagnosis, StepKind } from './domain'

/**
 * The manager's pure rules (ADR-0119): what it may answer, how many times it may be asked, and when a fix may go ahead. Zod-free so
 * the renderer can use it. The model's answer is hostile text: only fixed words choose an action, and every piece of text is cleaned,
 * capped and made inert before it is stored or shown. Nothing here starts a run.
 */

export const MANAGER_CAUSES = ['transient', 'step-output', 'step-prompt', 'task-too-big', 'environment', 'limit', 'unknown'] as const
export const MANAGER_ACTIONS = ['fix-and-retry', 'change-the-step', 'retry', 'needs-person'] as const

/** Diagnoses asked for one run, at most. Each one costs a model call and counts against the run's budget. */
export const MAX_DIAGNOSES_PER_RUN = 3
export const MAX_DIAGNOSIS_CHARS = 1_200
export const MAX_FIX_INSTRUCTIONS_CHARS = 2_000
export const MAX_NOTE_CHARS = 400

export const MANAGER_CAUSE_LABEL: Record<ManagerDiagnosis['cause'], string> = {
  transient: 'A temporary problem (timeout, provider error)',
  'step-output': 'The step wrote something that did not hold up',
  'step-prompt': 'The step’s own instructions lead it astray',
  'task-too-big': 'The task is too big for one step',
  environment: 'Something in the environment is missing or broken',
  limit: 'A limit or budget was reached',
  unknown: 'The cause is not clear'
}

export const MANAGER_ACTION_LABEL: Record<ManagerDiagnosis['action'], string> = {
  'fix-and-retry': 'Fix and retry',
  'change-the-step': 'Change the step',
  retry: 'Retry',
  'needs-person': 'Needs a person'
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g

/** Control characters out, template braces defused, trimmed and capped. Blank stays blank. */
export function inertText(value: unknown, max: number): string {
  if (typeof value !== 'string') return ''
  const text = value.replace(CONTROL, '').replace(/\{\{/g, '{ {').replace(/\}\}/g, '} }').trim()
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

const oneOf = <T extends string>(set: readonly T[], value: unknown): T | undefined => (typeof value === 'string' ? set.find((s) => s === value.trim().toLowerCase()) : undefined)

/**
 * A diagnosis from the model's JSON object, or nothing when it is not usable. A fix without instructions is not a fix: it becomes
 * `needs-person`, so the app never offers a button that would retry the same thing.
 */
export function parseDiagnosis(value: unknown, at: number): ManagerDiagnosis | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const v = value as Record<string, unknown>
  const text = inertText(v.diagnosis, MAX_DIAGNOSIS_CHARS)
  if (!text) return undefined
  const cause = oneOf(MANAGER_CAUSES, v.cause) ?? 'unknown'
  let action = oneOf(MANAGER_ACTIONS, v.action) ?? 'needs-person'
  const fixInstructions = inertText(v.fixInstructions, MAX_FIX_INSTRUCTIONS_CHARS)
  if (action === 'fix-and-retry' && !fixInstructions) action = 'needs-person'
  // The machine or a limit, not the work: no words to a model free a taken address or add allowance, so a retry would only spend (ADR-0169).
  if (action === 'fix-and-retry' && (cause === 'environment' || cause === 'limit')) action = 'needs-person'
  // A retry that changes nothing is only for a cause that can pass by itself.
  if (action === 'retry' && cause !== 'transient') action = fixInstructions ? 'fix-and-retry' : 'needs-person'
  const note = inertText(v.note, MAX_NOTE_CHARS)
  return { at, cause, action, text, ...(fixInstructions && action === 'fix-and-retry' ? { fixInstructions } : {}), ...(note ? { note } : {}) }
}

/** Step kinds a model writes: the only ones that can take the manager's words as feedback on a retry. */
const MODEL_KINDS: readonly StepKind[] = ['plan', 'generate', 'review', 'refine', 'test', 'document', 'custom']
export const isModelStepKind = (kind: StepKind | undefined): boolean => kind !== undefined && MODEL_KINDS.includes(kind)

export type ManagerRefusal = 'cap' | 'fix-failed-before' | 'already'

/**
 * Whether a diagnosis may be asked for. At most `MAX_DIAGNOSES_PER_RUN` per run; one that is already stored is not asked again; and when
 * the manager's fix of the same failure (same signature, same factory) did not work, it does not try again: a person decides.
 */
export function mayDiagnose(record: FailureRecord, all: readonly FailureRecord[]): { ok: true } | { ok: false; reason: ManagerRefusal } {
  if (record.diagnosis) return { ok: false, reason: 'already' }
  if (all.filter((r) => r.runId === record.runId && r.diagnosis).length >= MAX_DIAGNOSES_PER_RUN) return { ok: false, reason: 'cap' }
  return { ok: true }
}

/** True when the manager already fixed this failure once and the same failure came back (nothing closed it since). */
export function fixFailedBefore(record: FailureRecord, all: readonly FailureRecord[]): boolean {
  return all.some((r) => r.id !== record.id && r.factoryId === record.factoryId && r.signature === record.signature && r.fix && r.runId !== record.runId && !r.resolution)
}

/** What a fix may do for this record: only a model step takes feedback, and only one fix per failure. */
export function mayFix(record: FailureRecord, stepKind: StepKind | undefined, all: readonly FailureRecord[]): { ok: true } | { ok: false; reason: string } {
  if (record.fix) return { ok: false, reason: 'A fix was already tried for this failure.' }
  if (fixFailedBefore(record, all)) return { ok: false, reason: 'The same failure came back after the manager’s earlier fix. A person decides now.' }
  if (!isModelStepKind(stepKind)) return { ok: false, reason: 'Only a step a model writes can take feedback. Change the step or resume the run yourself.' }
  return { ok: true }
}
