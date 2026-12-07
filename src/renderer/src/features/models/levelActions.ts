import type { ModelLevel } from '@shared/domain'
import { isLocalLevel } from '@shared/domain-helpers'
import { useCatalog } from '@/state/catalog'
import { saveSettings } from '@/state/theme'
import { toStoredLevels, withoutLevel } from './levelHelpers'

/** Saves the list of levels (built-in ones renamed, and the ones the user made). Resolves to whether it was saved. */
export async function saveLevels(levels: readonly ModelLevel[]): Promise<boolean> {
  return !!(await saveSettings({ modelLevels: toStoredLevels(levels) }))
}

/** Deletes a level the user made, with everything that pointed at it in Settings. */
export async function deleteLevel(level: string): Promise<boolean> {
  const settings = useCatalog.getState().settings.data
  if (!settings || !isLocalLevel(level)) return false
  return !!(await saveSettings(withoutLevel(settings, level)))
}
