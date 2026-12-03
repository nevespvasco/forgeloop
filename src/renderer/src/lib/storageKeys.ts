/**
 * Keys for the small preferences the renderer caches in localStorage (theme, sidebar).
 *
 * Up to 0.3.x, when the app was called AI Factory, they were stored under `ai-factory.*`. Reads fall back to the old
 * key so nobody's theme or sidebar resets after the rename; writes only use the new one (ADR-0026).
 */
export const PREF_PREFIX = 'forgeloop.'
export const LEGACY_PREF_PREFIX = 'ai-factory.'

export const prefKey = (name: string): string => PREF_PREFIX + name

/** The stored value under the current key, else under the pre-rename key, else null. */
export function readPref(storage: Pick<Storage, 'getItem'>, name: string): string | null {
  return storage.getItem(PREF_PREFIX + name) ?? storage.getItem(LEGACY_PREF_PREFIX + name)
}
