import type { GitBranches, RunEvent } from '@shared/domain'

/** Commit message prefilled from the run's task: its first non-empty line, kept short. */
export function defaultCommitMessage(input: string, max = 72): string {
  const line = input.split('\n').map((l) => l.trim()).find(Boolean)
  if (!line) return 'Apply Forgeloop changes'
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line
}

/**
 * Files written by "Apply" that have not been committed yet, from a run's audit trail.
 * An apply after a commit makes the file pending again.
 */
export function pendingCommitFiles(events: readonly RunEvent[]): string[] {
  const pending = new Set<string>()
  for (const event of events) {
    if (event.type === 'artifact.applied') pending.add(event.file)
    else if (event.type === 'git.committed') for (const file of event.files) pending.delete(file)
  }
  return [...pending]
}

export interface ChangeKind {
  label: string
  tone: 'success' | 'warning' | 'error' | 'info' | 'neutral'
}

/** Human label for a porcelain `XY` status code. */
export function describeChange(code: string): ChangeKind {
  const trimmed = code.trim()
  if (trimmed === '??') return { label: 'Untracked', tone: 'info' }
  if (trimmed.includes('U') || code === 'AA' || code === 'DD') return { label: 'Conflict', tone: 'error' }
  if (trimmed.includes('D')) return { label: 'Deleted', tone: 'error' }
  if (trimmed.includes('R')) return { label: 'Renamed', tone: 'warning' }
  if (trimmed.includes('A')) return { label: 'Added', tone: 'success' }
  if (trimmed.includes('M')) return { label: 'Modified', tone: 'warning' }
  return { label: trimmed || 'Changed', tone: 'neutral' }
}

/** What the audit trail says about pushing: whether anything was committed, and the push that came after the last commit (if any). */
export function needsPush(events: readonly RunEvent[]): { committed: boolean; pushed?: Extract<RunEvent, { type: 'git.pushed' }> } {
  let committed = false
  let pushed: Extract<RunEvent, { type: 'git.pushed' }> | undefined
  for (const event of events) {
    if (event.type === 'git.committed') {
      committed = true
      pushed = undefined
    } else if (event.type === 'git.pushed') pushed = event
  }
  return { committed, ...(pushed ? { pushed } : {}) }
}

export interface PullTarget {
  /** `origin/develop`, as the user knows it. */
  value: string
  remote: string
  branch: string
}

/** The remote branches a pull can take, listed as `remote/branch`. */
export function pullTargets(data: Pick<GitBranches, 'branches'>): PullTarget[] {
  return data.branches.map(({ remote, branch }) => ({ value: `${remote}/${branch}`, remote, branch }))
}

/** What the dialog starts on: the branch the current one tracks, else the first one listed. */
export function defaultPullTarget(data: Pick<GitBranches, 'upstream'>, targets: readonly PullTarget[]): PullTarget | undefined {
  return targets.find((t) => t.value === data.upstream) ?? targets[0]
}

/** One line for the toast after a pull. */
export function describePull(result: { branch: string; remote: string; commits: number; files: number }): string {
  if (result.commits === 0) return `Already up to date with ${result.remote}/${result.branch}.`
  return `${result.commits} ${result.commits === 1 ? 'commit' : 'commits'}, ${result.files} ${result.files === 1 ? 'file' : 'files'} from ${result.remote}/${result.branch}.`
}
