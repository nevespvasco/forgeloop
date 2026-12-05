/**
 * Pure helpers for the sidebar's project tree and for selecting runs to clean up (ADR-0044).
 * Nothing here touches the bridge, so it is covered by plain unit tests.
 */
import type { Factory, Project } from '@shared/domain'

export const isArchived = (item: { archivedAt?: number | undefined }): boolean => item.archivedAt !== undefined

export interface TreeGroup {
  /** `project.id`, or `none` for factories that belong to no project. */
  key: string
  project: Project | null
  factories: Factory[]
}

export interface ProjectTree {
  /** Pinned factories, shown first whichever project they are in. */
  pinned: Factory[]
  /** Every active project (empty ones too, so a new factory can be added), then the "No project" group when it has any. */
  groups: TreeGroup[]
  archivedFactories: number
  archivedProjects: number
}

/**
 * Projects with the factories inside them. Archived projects and factories are left out and only counted. A factory whose
 * project is not known (its file is gone) is shown under "No project" rather than disappearing. Within a group the order
 * of `factories` is kept, so the caller decides it (pinned first, then most recently changed).
 */
export function buildProjectTree(projects: readonly Project[], factories: readonly Factory[]): ProjectTree {
  const active = projects.filter((p) => !isArchived(p)).sort((a, b) => a.name.localeCompare(b.name))
  const known = new Set(projects.map((p) => p.id))
  const visible = factories.filter((f) => !isArchived(f))
  const groups: TreeGroup[] = active.map((project) => ({ key: project.id, project, factories: visible.filter((f) => f.projectId === project.id) }))
  const loose = visible.filter((f) => !f.projectId || !known.has(f.projectId))
  if (loose.length > 0) groups.push({ key: 'none', project: null, factories: loose })
  return {
    pinned: visible.filter((f) => f.pinned),
    groups,
    archivedFactories: factories.filter(isArchived).length,
    archivedProjects: projects.filter(isArchived).length
  }
}

/** The ids between an anchor and a target in list order (both included): Shift-click selection. Without an anchor it is just the target. */
export function selectRange(ids: readonly string[], anchor: string | undefined, target: string): string[] {
  const to = ids.indexOf(target)
  if (to < 0) return []
  const from = anchor === undefined ? -1 : ids.indexOf(anchor)
  if (from < 0) return [target]
  return ids.slice(Math.min(from, to), Math.max(from, to) + 1)
}

/** The selection after a click: a plain click toggles one row, Shift extends from the anchor. */
export function toggleSelection(
  selected: ReadonlySet<string>,
  ids: readonly string[],
  target: string,
  options: { shift: boolean; anchor?: string }
): Set<string> {
  const next = new Set(selected)
  if (options.shift && options.anchor !== undefined) {
    // Shift sets the whole range to what the target is about to become.
    const on = !selected.has(target)
    for (const id of selectRange(ids, options.anchor, target)) {
      if (on) next.add(id)
      else next.delete(id)
    }
    return next
  }
  if (next.has(target)) next.delete(target)
  else next.add(target)
  return next
}

/**
 * The factories in the order the sidebar shows them, for Shift-click ranges: pinned first, then each group that is open.
 * A factory listed twice (pinned and in its project) counts once, at its first place.
 */
export function visibleFactoryOrder(tree: ProjectTree, collapsed: Readonly<Record<string, true>>): string[] {
  const seen = new Set<string>()
  const order: string[] = []
  const add = (f: Factory): void => {
    if (seen.has(f.id)) return
    seen.add(f.id)
    order.push(f.id)
  }
  tree.pinned.forEach(add)
  for (const group of tree.groups) if (!collapsed[group.key]) group.factories.forEach(add)
  return order
}
