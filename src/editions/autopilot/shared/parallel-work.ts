/**
 * Work that already exists for a task (ADR-0166): a branch, made by a person or another tool, whose name carries the task's id. Starting a
 * run beside it makes a second pull request for the same task, which conflicted in 16 places in a recorded case. Pure; the branch names come
 * from git and are shown only when they are plain.
 */

export const IGNORE_EXISTING_LABEL = 'autopilot:ignore-existing-branches'

const SAFE_BRANCH = /^[A-Za-z0-9._/-]{1,120}$/
const MAX_BRANCHES = 5_000
const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * The branches that name the task and are not the autopilot's own. The id must stand alone in the name (`mr-017` is in `feature/mr-017-x`
 * and not in `feature/mr-0170`), whatever the case. A task id that is not a plain token matches nothing.
 */
export function parallelBranches(taskId: string, branches: readonly string[]): string[] {
  const id = taskId.trim().toLowerCase()
  if (!/^[a-z0-9][a-z0-9._-]{0,40}$/.test(id)) return []
  const pattern = new RegExp(`(?:^|[^a-z0-9])${escape(id)}(?:[^a-z0-9]|$)`)
  return branches
    .slice(0, MAX_BRANCHES)
    .map((b) => b.replace(/^(?:refs\/heads\/|refs\/remotes\/origin\/|origin\/)/, ''))
    .filter((b) => !b.startsWith('autopilot/') && SAFE_BRANCH.test(b) && pattern.test(b.toLowerCase()))
    .filter((b, i, all) => all.indexOf(b) === i)
    .slice(0, 3)
}

/** Whether the task's labels say to start anyway. Anything but the exact label is a no. */
export const ignoresExistingBranches = (labels: readonly string[] | undefined): boolean => (labels ?? []).some((l) => l.trim().toLowerCase() === IGNORE_EXISTING_LABEL)

/** What the person reads when the run did not start, in fixed words. */
export const parallelWorkMessage = (taskId: string, found: readonly string[]): string =>
  `Work for ${taskId.slice(0, 40)} already exists on ${found.map((b) => `"${b}"`).join(', ')}. A second run would open a second pull request for the same task. Close or merge that work, or add the label ${IGNORE_EXISTING_LABEL} to start anyway.`
