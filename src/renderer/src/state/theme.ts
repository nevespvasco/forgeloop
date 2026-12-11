import { useEffect } from 'react'
import type { Settings } from '@shared/domain'
import { api } from '@/api'
import { errorMessage } from '@/lib/errors'
import { useCatalog } from './catalog'
import { toast } from './toasts'

/**
 * Keeps `<html>` in sync with the stored interface scale. The app has one theme (ADR-0084), so there is nothing
 * else to apply; the file keeps its name because `saveSettings` below is imported from it across the renderer.
 */
export function useApplyAppearance(): void {
  const scale = useCatalog((s) => s.settings.data?.uiScale ?? 1)
  useEffect(() => {
    document.documentElement.style.setProperty('--ui-scale', String(scale))
  }, [scale])
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings | null> {
  const catalog = useCatalog.getState()
  const previous = catalog.settings.data
  if (previous) catalog.setSettings({ ...previous, ...patch })
  try {
    const saved = await api.settings.set(patch)
    catalog.setSettings(saved)
    return saved
  } catch (error) {
    if (previous) catalog.setSettings(previous)
    toast.error('Could not save settings', errorMessage(error))
    return null
  }
}
