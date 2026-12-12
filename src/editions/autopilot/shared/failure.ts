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
