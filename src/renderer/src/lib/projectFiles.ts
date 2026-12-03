import type { ContextConfig, TreeNode } from '@shared/domain'

type Rules = Pick<ContextConfig, 'exclude' | 'disabledDefaults'>

/** A query with `*` or `?` is a glob, which also previews what an include pattern would pick up. */
export const isGlobQuery = (query: string): boolean => /[*?]/.test(query)

/**
 * What to change so that `pattern` (an entry's `ignoredBy`) stops ignoring it in this factory: the factory's own exclude is
 * removed, a default is switched off for the factory.
 */
export function stopIgnoring(context: Rules, pattern: string): Partial<Rules> {
  if (context.exclude.includes(pattern)) return { exclude: context.exclude.filter((p) => p !== pattern) }
  const disabled = context.disabledDefaults ?? []
  return disabled.includes(pattern) ? {} : { disabledDefaults: [...disabled, pattern] }
}

/** Splits a path around the first case-insensitive occurrence of a plain query, for highlighting. Glob queries are not highlighted. */
export function highlightParts(path: string, query: string): { text: string; hit: boolean }[] {
  const needle = query.trim()
  if (!needle || isGlobQuery(needle)) return [{ text: path, hit: false }]
  const at = path.toLowerCase().indexOf(needle.toLowerCase())
  if (at < 0) return [{ text: path, hit: false }]
  return [
    { text: path.slice(0, at), hit: false },
    { text: path.slice(at, at + needle.length), hit: true },
    { text: path.slice(at + needle.length), hit: false }
  ].filter((part) => part.text !== '')
}

/** The tree without ignored entries, for when the user has not asked to see them. */
export function withoutIgnored(nodes: readonly TreeNode[]): TreeNode[] {
  return nodes.filter((node) => !node.ignoredBy).map((node) => (node.children ? { ...node, children: withoutIgnored(node.children) } : node))
}

/** How many entries in a tree are ignored (shown next to the "Show ignored" switch). */
export function countIgnored(nodes: readonly TreeNode[]): number {
  return nodes.reduce((sum, node) => sum + (node.ignoredBy ? 1 : 0) + countIgnored(node.children ?? []), 0)
}
