/**
 * Checks for a step condition's regular expression, shared by the engine (which refuses a bad one at run time) and the
 * planner (which drops a bad one a model proposed). Pure and browser-safe.
 */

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
