import type { Project, RecentProject } from '@shared/domain'

/** Above this many projects the picker shows a filter box; below it a short list reads faster without one. */
export const PROJECT_FILTER_THRESHOLD = 6

/**
 * The projects a new factory can belong to, in the order the picker shows them: not archived, the ones used lately first
 * (the folder's place in `recentProjects`, else when the project last changed), then by name.
 *
 * With a query, every word must appear in the name or the path (case ignored). Projects whose name starts with the query
 * come first, then those whose name contains every word, then path-only matches; recency orders each group.
 */
export function rankProjects(projects: readonly Project[], recents: readonly RecentProject[] | undefined, query = ''): Project[] {
  const usedAt = new Map((recents ?? []).map((entry) => [entry.path, entry.lastUsedAt]))
  const lastUsed = (p: Project): number => Math.max(usedAt.get(p.path) ?? 0, p.updatedAt)
  const byRecency = projects
    .filter((p) => p.archivedAt === undefined)
    .sort((a, b) => lastUsed(b) - lastUsed(a) || a.name.localeCompare(b.name))

  const q = query.trim().toLowerCase()
  if (!q) return byRecency
  const words = q.split(/\s+/)
  const tier = (p: Project): number => {
    const name = p.name.toLowerCase()
    const path = p.path.toLowerCase()
    if (!words.every((w) => name.includes(w) || path.includes(w))) return -1
    if (name.startsWith(q)) return 0
    if (words.every((w) => name.includes(w))) return 1
    return 2
  }
  return byRecency
    .map((project) => ({ project, tier: tier(project) }))
    .filter((entry) => entry.tier >= 0)
    .sort((a, b) => a.tier - b.tier)
    .map((entry) => entry.project)
}
