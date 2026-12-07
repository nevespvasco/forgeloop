import type { Factory, SavedPreset } from '@shared/domain'
import { MAX_SAVED_PRESETS } from '@shared/domain-helpers'
import { api } from '@/api'
import { errorMessage } from '@/lib/errors'
import { applyPresetToFactory, factoriesFollowing } from '@/lib/modelStrategy'
import { useCatalog } from '@/state/catalog'
import { saveSettings } from '@/state/theme'
import { toast } from '@/state/toasts'

/** Adds a preset to Settings. Resolves to whether it was saved. */
export async function addPreset(preset: SavedPreset): Promise<boolean> {
  const saved = useCatalog.getState().settings.data?.savedPresets ?? []
  return !!(await saveSettings({ savedPresets: [...saved, preset].slice(0, MAX_SAVED_PRESETS) }))
}

/**
 * Saves an edited preset. The models follow on their own (they are read when a run starts); the tiers live on the steps, so
 * the factories that were on the old version get the new tiers written. Factories whose tiers were set by hand keep them.
 */
export async function updatePreset(next: SavedPreset): Promise<boolean> {
  const catalog = useCatalog.getState()
  const before = catalog.settings.data?.savedPresets ?? []
  const following = factoriesFollowing(catalog.factories.data, next.id, before)
  const after = before.map((p) => (p.id === next.id ? next : p))
  if (!(await saveSettings({ savedPresets: after }))) return false
  const providers = useCatalog.getState().providers.data
  const failed: string[] = []
  for (const factory of following as Factory[]) {
    try {
      useCatalog.getState().upsertFactory(await api.factories.save(applyPresetToFactory(factory, next.id, after, providers)))
    } catch (error) {
      failed.push(`${factory.name}: ${errorMessage(error)}`)
    }
  }
  if (failed.length > 0) toast.error('Some factories did not follow the change', failed.join('\n'))
  return true
}
