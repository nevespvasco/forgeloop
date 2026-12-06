/** Keys for the small preferences the renderer caches in localStorage (theme, sidebar). */
export const PREF_PREFIX = 'forgeloop.'

export const prefKey = (name: string): string => PREF_PREFIX + name

/** The stored value for a preference, or null. */
export function readPref(storage: Pick<Storage, 'getItem'>, name: string): string | null {
  return storage.getItem(PREF_PREFIX + name)
}
