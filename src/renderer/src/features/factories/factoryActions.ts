import type { Factory } from '@shared/domain'
import { api } from '@/api'
import { errorMessage } from '@/lib/errors'
import { askFactoryIdentity } from '@/state/identity'
import { confirmWithChoice } from '@/state/confirm'
import { useCatalog } from '@/state/catalog'
import { toast } from '@/state/toasts'
import { navigate } from '@/lib/router'
import { useTree, type HistoryScope } from '@/state/tree'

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

/**
 * Asks for a new name and description and saves them (ADR-0047). The name has to be free in the project. With the open editor's
 * `draft`, the change goes through it so its autosave and this one never disagree.
 */
export async function renameFactory(factory: Factory, draft?: { update(recipe: (f: Factory) => Factory): void; saveNow(): Promise<void> }): Promise<void> {
  if (draft) await draft.saveNow()
  const identity = await askFactoryIdentity(
    { name: factory.name, description: factory.description },
    { mode: 'rename', projectId: factory.projectId, excludeId: factory.id }
  )
  if (!identity || (identity.name === factory.name && identity.description === factory.description)) return
  try {
    if (draft) {
      draft.update((f) => ({ ...f, ...identity }))
      await draft.saveNow()
    } else {
      useCatalog.getState().upsertFactory(await api.factories.save({ ...factory, ...identity }))
    }
  } catch (error) {
    toast.error('Could not rename', errorMessage(error))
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
    if (path) toast.success('Factory exported', path)
  } catch (error) {
    toast.error('Export failed', errorMessage(error))
  }
}

const runsLabel = (n: number): string => `${n.toLocaleString()} ${n === 1 ? 'run' : 'runs'}`

/** How many runs (archived ones too) a factory has, so the dialog can say what goes with it; undefined when that could not be read. */
export async function countFactoryRuns(factoryId: string): Promise<number | undefined> {
  return api.runs
    .list({ factoryId, archived: 'include', limit: 100_000 })
    .then((runs) => runs.length)
    .catch(() => undefined)
}

/**
 * The run part of a delete confirmation. When the count could not be read the dialog says so and still offers the box,
 * unticked: with an unknown number of runs at stake, keeping them (archived) is the default that cannot lose anything.
 */
export function runsChoice(runs: number | undefined, whose: 'its' | 'their'): { note: string; checkbox?: { label: string; checked: boolean } } {
  if (runs === undefined) {
    return {
      note: `Could not count ${whose} runs. Tick the box to delete them too, or leave it to keep them in History, archived.`,
      checkbox: { label: `Also delete ${whose} runs`, checked: false }
    }
  }
  if (runs === 0) return { note: whose === 'its' ? 'It has no runs.' : 'They have no runs.' }
  return {
    note: `Leave the box ticked to remove ${whose} runs too, or untick it to keep them in History, archived.`,
    checkbox: { label: `Also delete ${whose} ${runsLabel(runs)}`, checked: true }
  }
}

/**
 * Asks first; resolves true when the factory was deleted. The box "also delete its runs" is ticked: untick it and the runs
 * stay in History, archived (ADR-0044).
 */
export async function deleteFactory(factory: Factory): Promise<boolean> {
  const runs = await countFactoryRuns(factory.id)
  const choice = runsChoice(runs, 'its')
  const { ok, checked } = await confirmWithChoice({
    title: `Delete “${factory.name}”?`,
    message: `The factory and its steps are removed. ${choice.note}`,
    confirmLabel: 'Delete factory',
    danger: true,
    ...(choice.checkbox ? { checkbox: choice.checkbox } : {})
  })
  if (!ok) return false
  try {
    await api.factories.delete(factory.id, { runs: checked ? 'delete' : 'archive' })
    useCatalog.getState().removeFactory(factory.id)
    toast.success('Factory deleted', choice.checkbox ? (checked ? `${runs === undefined ? 'Its runs' : runsLabel(runs)} deleted` : `${runs === undefined ? 'Its runs' : runsLabel(runs)} kept in History, archived`) : factory.name)
    return true
  } catch (error) {
    toast.error('Could not delete', errorMessage(error))
    return false
  }
}

/** Hides a factory from the sidebar and stops its schedule, or brings it back. Its runs stay where they are. */
export async function archiveFactory(factory: Factory, archived: boolean): Promise<boolean> {
  try {
    useCatalog.getState().upsertFactory(await api.factories.archive(factory.id, archived))
    toast.success(archived ? 'Factory archived' : 'Factory restored', archived ? 'Restore it from Archived on the Factories page.' : factory.name)
    return true
  } catch (error) {
    toast.error(archived ? 'Could not archive' : 'Could not restore', errorMessage(error))
    return false
  }
}

/** A copy of a factory in another project (an empty id takes the copy out of any project). */
export async function copyFactoryToProject(factory: Factory, projectId: string): Promise<Factory | null> {
  try {
    const copy = await api.factories.duplicate(factory.id, projectId)
    useCatalog.getState().upsertFactory(copy)
    toast.success('Factory copied', copy.projectId ? `${copy.name} now follows its project.` : copy.name)
    return copy
  } catch (error) {
    toast.error('Could not copy', errorMessage(error))
    return null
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

/** Archives several factories at once. One toast reports the ones that could not be archived. Resolves the ids that were. */
/**
 * Asked when Delete is pressed on selected factories: archive them (they can be restored) or delete them (the next dialog
 * says what goes with them). Resolves the ids that were archived or deleted.
 */
export async function removeFactories(factories: readonly Factory[]): Promise<string[]> {
  if (factories.length === 0) return []
  const many = factories.length === 1 ? `“${factories[0]?.name}”` : `${factories.length} factories`
  const { ok, alternate } = await confirmWithChoice({
    title: `Delete or archive ${many}?`,
    message: 'Archive hides them from the sidebar and keeps everything, so you can restore them. Delete removes them for good.',
    confirmLabel: 'Delete…',
    alternateLabel: 'Archive',
    danger: true
  })
  if (alternate) return archiveFactories(factories)
  return ok ? deleteFactories(factories) : []
}

export async function archiveFactories(factories: readonly Factory[]): Promise<string[]> {
  const done: string[] = []
  const failed: string[] = []
  for (const f of factories) {
    try {
      useCatalog.getState().upsertFactory(await api.factories.archive(f.id, true))
      done.push(f.id)
    } catch {
      failed.push(f.name)
    }
  }
  if (done.length > 0) toast.success(`${done.length} ${done.length === 1 ? 'factory' : 'factories'} archived`, 'Restore them from Archived on the Factories page.')
  if (failed.length > 0) toast.error('Could not archive some factories', failed.join(', '))
  return done
}

/**
 * Deletes several factories after one confirmation that sums their runs. The box "also delete their runs" is ticked: untick
 * it and the runs stay in History, archived. A factory with a run in progress is refused by the core and reported, not skipped silently.
 */
export async function deleteFactories(factories: readonly Factory[]): Promise<string[]> {
  const counts = await Promise.all(factories.map((f) => countFactoryRuns(f.id)))
  const runs = counts.some((c) => c === undefined) ? undefined : counts.reduce<number>((a, b) => a + (b ?? 0), 0)
  const choice = runsChoice(runs, 'their')
  const { ok, checked } = await confirmWithChoice({
    title: `Delete ${factories.length} ${factories.length === 1 ? 'factory' : 'factories'}?`,
    message: `The factories and their steps are removed. ${choice.note}`,
    confirmLabel: 'Delete factories',
    danger: true,
    ...(choice.checkbox ? { checkbox: choice.checkbox } : {})
  })
  if (!ok) return []
  const done: string[] = []
  const failed: string[] = []
  for (const f of factories) {
    try {
      await api.factories.delete(f.id, { runs: checked ? 'delete' : 'archive' })
      useCatalog.getState().removeFactory(f.id)
      done.push(f.id)
    } catch {
      failed.push(f.name)
    }
  }
  if (done.length > 0) toast.success(`${done.length} ${done.length === 1 ? 'factory' : 'factories'} deleted`, choice.checkbox ? (checked ? 'Their runs were deleted too' : 'Their runs are kept in History, archived') : undefined)
  if (failed.length > 0) toast.error('Could not delete some factories', `${failed.join(', ')}. One may have a run in progress.`)
  return done
}

/** History, opened already narrowed to a project or factory with selection on, to delete or archive runs. */
export function cleanUpRuns(scope: HistoryScope): void {
  useTree.getState().setHistoryScope({ ...scope, select: true })
  navigate({ page: 'history' })
}
