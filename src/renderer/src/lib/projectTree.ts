/**
 * Pure helpers for the sidebar's factories and for selecting runs to clean up (ADR-0044).
 * Nothing here touches the bridge, so it is covered by plain unit tests.
 */
import type { Factory } from '@shared/domain'

export const isArchived = (item: { archivedAt?: number | undefined }): boolean => item.archivedAt !== undefined

/** How many factories the sidebar lists: enough to go back to, few enough to read at once. */
const SHORTLIST = 6

/** The factories one press away in the sidebar: the pinned ones, or the most recently changed when none is pinned. */
export function sidebarFactories(factories: readonly Factory[]): { pinned: boolean; items: Factory[] } {
  const visible = factories.filter((f) => !isArchived(f))
  const pinned = visible.filter((f) => f.pinned)
  if (pinned.length > 0) return { pinned: true, items: pinned }
  return { pinned: false, items: [...visible].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, SHORTLIST) }
}

/** What the Archived button counts: it is only there when there is something to restore. */
export const archivedCount = (...lists: readonly (readonly { archivedAt?: number | undefined }[])[]): number => lists.reduce((n, list) => n + list.filter(isArchived).length, 0)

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
