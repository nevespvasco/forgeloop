/**
 * What a page can hold that is not saved yet, as fixed words: the page tells the main process only these, never a name or any text,
 * and the main process writes the question from them (ADR-0179). Zod-free.
 */
export const UNSAVED_KINDS = ['project', 'template', 'memory', 'provider', 'integration'] as const
export type UnsavedKind = (typeof UNSAVED_KINDS)[number]

const WORDS: Record<UnsavedKind, string> = { project: 'a project', template: 'a template', memory: 'a memory note', provider: 'a provider', integration: 'an integration' }

/** What arrived from a page, reduced to the known kinds, once each. Anything else counts as nothing. */
export function toUnsavedKinds(value: unknown): UnsavedKind[] {
  return Array.isArray(value) ? UNSAVED_KINDS.filter((kind) => value.includes(kind)) : []
}

/** "a project", "a project and a template", "a project, a template and a provider". */
export function describeUnsaved(kinds: readonly UnsavedKind[]): string {
  const words = kinds.map((kind) => WORDS[kind])
  const last = words.pop() ?? ''
  return words.length > 0 ? `${words.join(', ')} and ${last}` : last
}
