import type { Factory } from '@shared/domain'
import { api } from '@/api'
import { errorMessage } from '@/lib/errors'
import { confirm } from '@/state/confirm'
import { useCatalog } from '@/state/catalog'
import { toast } from '@/state/toasts'

export async function togglePin(factory: Factory): Promise<void> {
  const catalog = useCatalog.getState()
  catalog.upsertFactory({ ...factory, pinned: !factory.pinned })
  try {
    catalog.upsertFactory(await api.factories.save({ ...factory, pinned: !factory.pinned }))
  } catch (error) {
    catalog.upsertFactory(factory)
    toast.error('Could not update pin', errorMessage(error))
  }
}

export async function duplicateFactory(id: string): Promise<Factory | null> {
  try {
    const copy = await api.factories.duplicate(id)
    useCatalog.getState().upsertFactory(copy)
    toast.success('Factory duplicated', copy.name)
    return copy
  } catch (error) {
    toast.error('Could not duplicate', errorMessage(error))
    return null
  }
}

export async function exportFactory(id: string): Promise<void> {
  try {
    const path = await api.factories.exportToFile(id)
    if (path) toast.success('Workflow exported', path)
  } catch (error) {
    toast.error('Export failed', errorMessage(error))
  }
}

/** Asks first; resolves true when the factory was deleted. */
export async function deleteFactory(factory: Factory): Promise<boolean> {
  const ok = await confirm({
    title: `Delete “${factory.name}”?`,
    message: 'The factory and its steps are removed. Past runs stay in History.',
    confirmLabel: 'Delete factory',
    danger: true
  })
  if (!ok) return false
  try {
    await api.factories.delete(factory.id)
    useCatalog.getState().removeFactory(factory.id)
    toast.success('Factory deleted', factory.name)
    return true
  } catch (error) {
    toast.error('Could not delete', errorMessage(error))
    return false
  }
}

/** Opens the native folder picker. Resolves the chosen path, or null when cancelled or the picker failed (toasted). */
export async function pickProjectFolder(): Promise<string | null> {
  try {
    return (await api.project.pickDirectory()) ?? null
  } catch (error) {
    toast.error('Could not open the folder picker', errorMessage(error))
    return null
  }
}
