import type { MemoryEntry } from '@shared/domain'

export interface KitMemory {
  id: string
  category: string
  text: string
  source: string
  date: string
}

export interface KitCategory {
  id: string
  label: string
}

/** The scopes a note can belong to: global, then each factory by name. A scope whose factory is gone is named so. */
export function memoryCategories(entries: readonly MemoryEntry[], factories: readonly { id: string; name: string }[]): KitCategory[] {
  const names = new Map(factories.map((f) => [f.id, f.name]))
  const scopes = new Set<string>(['global', ...factories.map((f) => f.id), ...entries.map((e) => e.scope)])
  return [...scopes].map((id) => ({ id, label: id === 'global' ? 'Global' : (names.get(id) ?? 'Deleted factory') }))
}

/**
 * A note as the kit's memory list takes it. The kit has one line of text, so the title (when there is one) leads it; the source
 * says where the note came from and the date when it was written.
 */
export function toKitMemory(entry: MemoryEntry, locale?: string): KitMemory {
  return {
    id: entry.id,
    category: entry.scope,
    text: entry.title ? `${entry.title}: ${entry.text}` : entry.text,
    source: entry.source ? 'From a run' : 'Written by you',
    date: new Date(entry.createdAt).toLocaleDateString(locale, { month: 'short', day: 'numeric' })
  }
}
