/** Why a task is blocked rather than carried on. The queue moves to the next task; the work stays in a draft pull request. */
export type BlockReason = 'checks-not-green' | 'budget-exhausted' | 'needs-answer' | 'missing-access' | 'missing-env' | 'no-integration-branch' | 'conflicts'

export interface FailureInput {
  fixAttempts: number
  maxFixAttempts: number
  checksFailing: boolean
  budgetExhausted: boolean
  unansweredQuestion: boolean
  missingEnvKeys: string[]
  prodAccessNeeded: string[]
}

/** The reason to block, or `undefined` to carry on. The first matching reason is the one reported. */
export function blockReason(input: FailureInput): { reason: BlockReason; text: string } | undefined {
  if (input.prodAccessNeeded.length) return { reason: 'missing-access', text: `Needs access to production for ${input.prodAccessNeeded.join(', ')}. Allow it for that key in the project's setup, or give it another value.` }
  if (input.missingEnvKeys.length) return { reason: 'missing-env', text: `Missing environment keys: ${input.missingEnvKeys.join(', ')}.` }
  if (input.unansweredQuestion) return { reason: 'needs-answer', text: 'A question only you can answer came up.' }
  if (input.budgetExhausted) return { reason: 'budget-exhausted', text: 'The task used its budget before it was finished.' }
  if (input.checksFailing && input.fixAttempts >= input.maxFixAttempts) return { reason: 'checks-not-green', text: `Checks were still failing after ${input.fixAttempts} fix attempts.` }
  return undefined
}

/** Worktrees of a blocked task are kept this long so the work can be looked at, then removed. */
export const BLOCKED_WORKTREE_DAYS = 7

/** What a task's reason may hold (the store cuts it there). */
export const REASON_CHARS = 500

/**
 * A block reason with its context: the engine's own line first (cut short when there is more to say), then why it happened, as much as
 * fits. The person reads it on the Work list and the task page, in every source, so it has to carry the "why" itself.
 */
export function reasonWithContext(text: string, why: string | undefined, max = REASON_CHARS): string {
  const line = text.replace(/\s+/g, ' ').trim()
  const context = why?.replace(/\s+/g, ' ').trim()
  if (!context || line.includes(context)) return line.slice(0, max)
  const head = line.length > 150 ? `${line.slice(0, 149)}…` : line
  const room = max - head.length - 6
  if (room < 40) return line.slice(0, max)
  const body = context.length > room ? `${context.slice(0, room - 1)}…` : context
  return `${head} Why: ${body}`
}
