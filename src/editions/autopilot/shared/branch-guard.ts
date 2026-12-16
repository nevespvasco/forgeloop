import type { EditionProjectConfig } from './types'

/** A branch pattern: an exact name, or a name with one `*` that matches any run of characters (`release/*`). */
export function branchMatches(pattern: string, branch: string): boolean {
  // Case-insensitive: `Main` and `main` are the same branch on a case-insensitive file system (macOS, Windows).
  const p = pattern.trim().toLowerCase()
  const b = branch.trim().toLowerCase().replace(/^refs\/(heads|remotes)\//, '').replace(/^origin\//, '')
  if (!p || !b) return false
  const star = p.indexOf('*')
  if (star === -1) return p === b
  return b.startsWith(p.slice(0, star)) && b.endsWith(p.slice(star + 1)) && b.length >= p.length - 1
}

export function isProdBranch(branch: string, prodBranches: readonly string[]): boolean {
  return prodBranches.some((pattern) => branchMatches(pattern, branch))
}

export type GuardedAction = 'pull-request' | 'push' | 'merge' | 'worktree' | 'write'

/**
 * Nothing the edition does touches production (ADR-0094). Every pull request, push, merge and worktree base goes through here;
 * it throws instead of returning, so a caller cannot forget to look at the answer.
 */
export function assertNotProd(branch: string, config: Pick<EditionProjectConfig, 'prodBranches' | 'integrationBranch'>, action: GuardedAction): void {
  if (isProdBranch(branch, config.prodBranches)) throw new Error(`Autopilot never does a ${action} on "${branch}": it is a production branch.`)
}

/**
 * The branch a task's work is compared with, starts from and lands on (ADR-0138): the branch it was moved to when its code was
 * there and not on the integration branch yet, otherwise the integration branch. Everything that means "the task's base" reads it.
 */
export function taskBase(row: { baseBranch?: string }, config: Pick<EditionProjectConfig, 'integrationBranch'>): string {
  return row.baseBranch?.trim() || config.integrationBranch
}

/** Whether a project can have autonomy switched on, and what is missing, in words for the person. */
export function branchIssues(config: Pick<EditionProjectConfig, 'prodBranches' | 'integrationBranch'>, existingBranches?: readonly string[]): string[] {
  const issues: string[] = []
  const integration = config.integrationBranch.trim()
  if (!integration) issues.push('Choose the integration branch (for example develop): work never starts from or lands on a production branch.')
  else if (isProdBranch(integration, config.prodBranches)) issues.push(`"${integration}" is marked as production, so it cannot be the integration branch.`)
  else if (existingBranches && !existingBranches.includes(integration)) issues.push(`The branch "${integration}" does not exist yet. Create it from your production branch to turn autonomy on.`)
  if (config.prodBranches.length === 0) issues.push('Mark at least one production branch so the app knows what it must never touch.')
  return issues
}
