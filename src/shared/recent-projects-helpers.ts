/** Zod-free helpers for the list of project folders the user worked with lately (`Settings.recentProjects`). */
import type { RecentProject } from './domain'
import { trimChars } from './paths'

/** How many folders are remembered. */
export const MAX_RECENT_PROJECTS = 12

/** `path` becomes the most recent entry (moved up if it was there), and the list is capped. */
export function touchRecentProject(list: readonly RecentProject[] | undefined, path: string, now: number, cap = MAX_RECENT_PROJECTS): RecentProject[] {
  const clean = path.trim()
  if (!clean) return [...(list ?? [])]
  return [{ path: clean, lastUsedAt: now }, ...(list ?? []).filter((entry) => entry.path !== clean)].slice(0, cap)
}

export const removeRecentProject = (list: readonly RecentProject[] | undefined, path: string): RecentProject[] =>
  (list ?? []).filter((entry) => entry.path !== path)

/** Most recent first, without `exclude` (the folder already chosen), at most `limit` entries. */
export function recentProjectChoices(list: readonly RecentProject[] | undefined, exclude: string | undefined, limit = 5): RecentProject[] {
  return [...(list ?? [])]
    .filter((entry) => entry.path !== exclude)
    .sort((a, b) => b.lastUsedAt - a.lastUsedAt)
    .slice(0, limit)
}

/** The folder name and where it sits: `{ name: 'api', parent: '~/work' }`. Handles both separators. */
export function describeProjectPath(path: string, home?: string): { name: string; parent: string } {
  const trimmed = trimChars(path, '\\/', 'end')
  const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  const name = cut >= 0 ? trimmed.slice(cut + 1) : trimmed
  let parent = cut > 0 ? trimmed.slice(0, cut) : cut === 0 ? '/' : ''
  if (home && (parent === home || parent.startsWith(`${home}/`))) parent = `~${parent.slice(home.length)}`
  return { name: name || trimmed, parent }
}
