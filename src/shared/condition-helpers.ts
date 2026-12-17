/**
 * Checks for a step condition's regular expression, shared by the engine (which refuses a bad one at run time) and the
 * planner (which drops a bad one a model proposed). Pure and browser-safe.
 */
import type { Condition } from './domain'

export const MAX_REGEX_SOURCE = 500
const BRACE_QUANTIFIER = /^\{\d+(?:,\d*)?\}/

/** The length of a quantifier starting at `source[i]` (`+`, `*` or `{n}`, `{n,}`, `{n,m}`), or 0 when there is none. */
function quantifierAt(source: string, i: number): number {
  const c = source[i]
  if (c === '+' || c === '*') return 1
  if (c === '{') return BRACE_QUANTIFIER.exec(source.slice(i, i + 24))?.[0].length ?? 0
  return 0
}

/**
 * Whether a repeated group contains a repetition, e.g. `(a+)+` or `((a*)b)*`: the classic catastrophic-backtracking shape.
 * A single linear scan (escapes and character classes are skipped), so the check itself cannot backtrack.
 */
function hasNestedQuantifier(source: string): boolean {
  const groups: boolean[] = []
  let inClass = false
  for (let i = 0; i < source.length; i++) {
    const c = source[i]
    if (c === '\\') {
      i++
      continue
    }
    if (inClass) {
      if (c === ']') inClass = false
      continue
    }
    if (c === '[') inClass = true
    else if (c === '(') groups.push(false)
    else if (c === ')') {
      const repeatsInside = groups.pop() ?? false
      const quantified = quantifierAt(source, i + 1) > 0
      if (repeatsInside && quantified) return true
      if ((repeatsInside || quantified) && groups.length > 0) groups[groups.length - 1] = true
    } else if (groups.length > 0 && quantifierAt(source, i) > 0) groups[groups.length - 1] = true
  }
  return false
}

/** Why a `matches` condition's pattern cannot be used, or `undefined` when it is fine (best effort; JS has no regex timeout). */
export function conditionRegexProblem(source: string): string | undefined {
  if (source.length > MAX_REGEX_SOURCE) return `Condition regex is too long (max ${MAX_REGEX_SOURCE} characters).`
  if (hasNestedQuantifier(source)) return `Condition regex "${source}" has nested repetition and could hang the app. Simplify it.`
  try {
    new RegExp(source, 'i')
  } catch (error) {
    return `Condition regex "${source}" is invalid: ${error instanceof Error ? error.message : String(error)}`
  }
  return undefined
}

/** A condition's pattern cannot be used. The engine turns it into a failed step; it never quietly skips one. */
export class ConditionError extends Error {}

/** A `matches` condition looks at no more than this many characters of the output. */
export const MAX_REGEX_HAYSTACK = 200_000

const clipValue = (s: string, n = 80): string => (s.length > n ? `${s.slice(0, n)}…` : s)

/**
 * Evaluate a step's text `when` (`contains`, `not-contains`, `matches`) against the previous output or a named step's output.
 * A source with no output is "not met", with a reason. An unusable regex throws `ConditionError`.
 * Judged conditions are answered elsewhere (ADR-0066).
 */
export function evaluateTextCondition(
  when: Pick<Condition, 'source' | 'op' | 'value' | 'of'>,
  previous: string,
  outputs: ReadonlyMap<string, string>,
  /** The choice a person made at each step's gate, by step id (ADR-0145). */
  gateAnswers: ReadonlyMap<string, string> = new Map()
): { pass: boolean; reason?: string } {
  const source = when.source || 'previous'
  if (when.of === 'gate') {
    if (when.op === 'judged') throw new ConditionError('A person’s choice is compared as text, not judged by an AI.')
    if (!gateAnswers.has(source)) return { pass: false, reason: `Condition not met: nobody chose at the gate of "${source}".` }
  }
  const text = when.of === 'gate' ? gateAnswers.get(source) : source === 'previous' ? previous : outputs.get(source)
  if (text === undefined) return { pass: false, reason: `Condition not met: step "${source}" has no output.` }
  let pass: boolean
  if (when.op === 'matches') {
    const problem = conditionRegexProblem(when.value)
    if (problem) throw new ConditionError(problem)
    pass = new RegExp(when.value, 'i').test(text.slice(0, MAX_REGEX_HAYSTACK))
  } else {
    const found = text.toLowerCase().includes(when.value.toLowerCase())
    pass = when.op === 'contains' ? found : !found
  }
  return pass ? { pass } : { pass, reason: `Condition not met: ${source} ${when.op.replace('-', ' ')} "${clipValue(when.value)}".` }
}

/* ------------------------- judged conditions (ADR-0066) ------------------------- */

/** The longest question a judged condition may ask. */
export const MAX_JUDGED_QUESTION = 500
export const DEFAULT_YES_ABOVE = 0.7
export const DEFAULT_NO_BELOW = 0.3

export type JudgeOutcome = 'yes' | 'no' | 'unsure'

/**
 * Why a judged condition cannot be used, or `undefined` when it is fine. Checks the question and that the two thresholds
 * are probabilities with `noBelow` not above `yesAbove`. Shared by the editor, the engine and the schema.
 */
export function judgedConditionProblem(question: string | undefined, yesAbove: number, noBelow: number): string | undefined {
  const q = (question ?? '').trim()
  if (!q) return 'Write the question the AI should answer yes or no.'
  if (q.length > MAX_JUDGED_QUESTION) return `The question is too long (max ${MAX_JUDGED_QUESTION} characters).`
  if (!Number.isFinite(yesAbove) || !Number.isFinite(noBelow) || yesAbove < 0 || yesAbove > 1 || noBelow < 0 || noBelow > 1)
    return 'The limits must be between 0 and 1.'
  if (noBelow > yesAbove) return '"No" limit cannot be above the "yes" limit.'
  return undefined
}

/** Compares a probability of "yes" with the two limits. A value that is not a probability is never a yes or a no. */
export function judgeOutcome(probability: number, yesAbove: number, noBelow: number): JudgeOutcome {
  if (!Number.isFinite(probability) || probability < 0 || probability > 1) return 'unsure'
  if (probability >= yesAbove) return 'yes'
  if (probability <= noBelow) return 'no'
  return 'unsure'
}

/** "82%" for a probability, for messages and the audit trail. */
export const formatProbability = (p: number): string => `${Math.round(p * 100)}%`

/** The last choice a person made at each step's gate, by step id (ADR-0145). Read from the run's own records, never from the UI. */
export function gateAnswersOf(stepRuns: readonly { stepId: string; gateAnswer?: string }[]): Map<string, string> {
  const answers = new Map<string, string>()
  for (const r of stepRuns) if (r.gateAnswer !== undefined) answers.set(r.stepId, r.gateAnswer)
  return answers
}
