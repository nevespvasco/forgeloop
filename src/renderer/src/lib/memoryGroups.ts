import type { MemoryEntry } from '@shared/domain'

/**
 * Above this a note stops reading like a fact and starts reading like a run report. Memory is for short, lasting facts the
 * project's own docs do not say; a long note eats the per-run budget. A hint only: nothing refuses a long note.
 */
export const LONG_NOTE_CHARS = 600

export const isLongNote = (entry: Pick<MemoryEntry, 'text'>): boolean => entry.text.trim().length > LONG_NOTE_CHARS

export interface MemoryFactoryRef {
  id: string
  name: string
  projectName?: string
  /** Some step's prompt has `{{memory}}`, so a run of this factory actually reads its notes. */
  reads: boolean
}

export type MemoryGroup =
  | { kind: 'global'; id: 'global'; entries: MemoryEntry[] }
  | { kind: 'factory'; id: string; factory: MemoryFactoryRef; entries: MemoryEntry[] }
  | { kind: 'orphan'; id: string; entries: MemoryEntry[] }

const order = (a: MemoryEntry, b: MemoryEntry): number => Number(b.pinned) - Number(a.pinned) || b.createdAt - a.createdAt

/**
 * The entries as the person should think about them: by who reads them. Global first (every factory, every project), then
 * one group per factory by name, then notes whose factory is gone (nobody reads them). Empty groups are left out, except
 * global when `keepGlobal` is set.
 */
export function groupMemory(entries: readonly MemoryEntry[], factories: readonly MemoryFactoryRef[], keepGlobal = false): MemoryGroup[] {
  const byScope = new Map<string, MemoryEntry[]>()
  for (const entry of entries) byScope.set(entry.scope, [...(byScope.get(entry.scope) ?? []), entry])
  const groups: MemoryGroup[] = []
  const global = (byScope.get('global') ?? []).sort(order)
  if (global.length > 0 || keepGlobal) groups.push({ kind: 'global', id: 'global', entries: global })
  for (const factory of [...factories].sort((a, b) => a.name.localeCompare(b.name))) {
    const own = byScope.get(factory.id)
    if (own?.length) groups.push({ kind: 'factory', id: factory.id, factory, entries: own.sort(order) })
  }
  const known = new Set(['global', ...factories.map((f) => f.id)])
  for (const [scope, own] of byScope) if (!known.has(scope)) groups.push({ kind: 'orphan', id: scope, entries: own.sort(order) })
  return groups
}

/**
 * What one run of a factory is offered: the global notes plus its own, in characters. Before the budget cut, so it can be
 * compared with the budget. The core builds the real block (`core/memory.ts`); this is the same filter, for display.
 */
export function charsForFactory(entries: readonly MemoryEntry[], factoryId: string): number {
  return entries.filter((e) => e.scope === 'global' || e.scope === factoryId).reduce((sum, e) => sum + e.text.length, 0)
}
