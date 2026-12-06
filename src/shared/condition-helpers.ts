/**
 * Checks for a step condition's regular expression, shared by the engine (which refuses a bad one at run time) and the
 * planner (which drops a bad one a model proposed). Pure and browser-safe.
 */

export const MAX_REGEX_SOURCE = 500
/** A quantified group that itself contains a quantifier, e.g. `(a+)+`: the classic catastrophic-backtracking shape. */
const NESTED_QUANTIFIER = /\((?:[^()\\]|\\.)*[+*](?:\?)?\)(?:[+*]|\{\d*,?\d*\})/

/** Why a `matches` condition's pattern cannot be used, or `undefined` when it is fine (best effort; JS has no regex timeout). */
export function conditionRegexProblem(source: string): string | undefined {
  if (source.length > MAX_REGEX_SOURCE) return `Condition regex is too long (max ${MAX_REGEX_SOURCE} characters).`
  if (NESTED_QUANTIFIER.test(source)) return `Condition regex "${source}" has nested repetition and could hang the app. Simplify it.`
  try {
    new RegExp(source, 'i')
  } catch (error) {
    return `Condition regex "${source}" is invalid: ${error instanceof Error ? error.message : String(error)}`
  }
  return undefined
}
