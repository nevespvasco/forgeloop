import type { CheckRun, CiState, CiWatch, PrRef, WorkItemRef } from '@shared/domain'

export const CI_BADGE: Record<CiState, { tone: 'success' | 'error' | 'warning' | 'neutral'; label: string }> = {
  success: { tone: 'success', label: 'Checks passed' },
  failure: { tone: 'error', label: 'Checks failed' },
  pending: { tone: 'warning', label: 'Checks running' },
  none: { tone: 'neutral', label: 'No checks' }
}

export const shortSha = (sha: string | undefined): string => (sha ? sha.slice(0, 7) : '')

/** The pull request a work item points at, or undefined for issues and Notion pages. */
export function prRefOf(ref: WorkItemRef): PrRef | undefined {
  return ref.source === 'github' && ref.kind === 'pr' ? { repo: ref.repo, number: ref.number } : undefined
}

export function checkBadge(check: Pick<CheckRun, 'status' | 'conclusion'>): { tone: 'success' | 'error' | 'warning' | 'neutral'; label: string } {
  if (check.status !== 'completed') return { tone: 'warning', label: check.status === 'queued' ? 'Queued' : 'Running' }
  switch (check.conclusion) {
    case 'success':
      return { tone: 'success', label: 'Passed' }
    case 'failure':
    case 'timed_out':
    case 'startup_failure':
      return { tone: 'error', label: check.conclusion === 'timed_out' ? 'Timed out' : 'Failed' }
    case 'skipped':
    case 'neutral':
      return { tone: 'neutral', label: check.conclusion === 'skipped' ? 'Skipped' : 'Neutral' }
    case 'cancelled':
      return { tone: 'warning', label: 'Cancelled' }
    case 'action_required':
    case 'stale':
      return { tone: 'warning', label: 'Needs attention' }
    default:
      return { tone: 'neutral', label: 'Unknown' }
  }
}

/** What the automatic fixer has done for this pull request, in one line the panel shows under the switch. */
export function fixSummary(watch: Pick<CiWatch, 'fixedShas' | 'maxAttempts' | 'lastSkip'>): string {
  const used = `${watch.fixedShas.length} of ${watch.maxAttempts} fix attempts used`
  return watch.lastSkip ? `${used}. ${watch.lastSkip}` : used
}

/** Open items first, running ones before finished ones, so what needs a look is on top. */
export function sortChecks<T extends Pick<CheckRun, 'status' | 'conclusion' | 'name'>>(checks: readonly T[]): T[] {
  const rank = (c: T): number => (c.status === 'completed' ? (c.conclusion === 'failure' || c.conclusion === 'timed_out' || c.conclusion === 'startup_failure' ? 0 : c.conclusion === 'success' ? 3 : 2) : 1)
  return [...checks].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
}
