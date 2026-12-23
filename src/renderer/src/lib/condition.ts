import type { Condition } from '@shared/domain'
import { DEFAULT_NO_BELOW, DEFAULT_YES_ABOVE, conditionRegexProblem, judgedConditionProblem } from '@shared/condition-helpers'

export const CONDITION_OPS: readonly { value: Condition['op']; label: string }[] = [
  { value: 'contains', label: 'contains' },
  { value: 'not-contains', label: 'does not contain' },
  { value: 'matches', label: 'matches a pattern (regex)' },
  { value: 'judged', label: 'is judged yes by AI' }
]

/** The condition kinds that look at the text itself: they need no service. */
export const TEXT_CONDITION_OPS = CONDITION_OPS.filter((o) => o.value !== 'judged')

export const isJudged = (condition: Pick<Condition, 'op'> | undefined): boolean => condition?.op === 'judged'

/** Error for a `when` condition, or undefined when it is usable. A `matches` value must compile as a regular expression. */
export function validateCondition(condition: Pick<Condition, 'op' | 'value'> & Partial<Pick<Condition, 'question' | 'yesAbove' | 'noBelow'>>): string | undefined {
  if (condition.op === 'judged') return judgedConditionProblem(condition.question, condition.yesAbove ?? DEFAULT_YES_ABOVE, condition.noBelow ?? DEFAULT_NO_BELOW)
  if (condition.value.trim() === '') return 'Enter the text to look for.'
  if (condition.op === 'matches') {
    try {
      new RegExp(condition.value, 'i')
    } catch (error) {
      return `Invalid regular expression: ${error instanceof Error ? error.message.replace(/^Invalid regular expression: /, '') : 'does not compile'}`
    }
    return conditionRegexProblem(condition.value)
  }
  return undefined
}

/** One-line description, e.g. `Review output contains "LGTM"`. `labelOf` maps a source id to a display name. */
export function describeCondition(condition: Condition, labelOf: (source: string) => string = (s) => s): string {
  if (condition.of === 'gate') {
    const name = labelOf(condition.source).replace(/ output$/, '')
    return condition.op === 'not-contains' ? `your choice at ${name} is not “${condition.value}”` : `your choice at ${name} is “${condition.value}”`
  }
  const source = condition.source === 'previous' ? 'Previous output' : labelOf(condition.source)
  if (condition.op === 'judged') return `${source}: AI says yes to “${(condition.question ?? '').trim()}”`
  const op = CONDITION_OPS.find((o) => o.value === condition.op)?.label ?? condition.op
  return condition.op === 'matches' ? `${source} ${op} /${condition.value}/` : `${source} ${op} “${condition.value}”`
}

/** A probability as a whole percentage for an input, and back. */
export const toPercent = (p: number): number => Math.round(p * 100)
export const fromPercent = (n: number): number => Math.min(1, Math.max(0, n / 100))
