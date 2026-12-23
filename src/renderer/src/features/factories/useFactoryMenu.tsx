import { useState, type ReactNode } from 'react'
import type { Factory } from '@shared/domain'
import { api } from '@/api'
import type { MenuItem } from '@/components/Menu'
import { useSaveAsTemplate } from '@/features/templates/useSaveAsTemplate'
import { errorMessage } from '@/lib/errors'
import { navigate, parseHash } from '@/lib/router'
import { toast } from '@/state/toasts'
import { useTree } from '@/state/tree'
import { archiveFactory, cleanUpRuns, deleteFactory, duplicateFactory, exportFactory, renameFactory, togglePin } from './factoryActions'
import type { FactoryDraft } from './useFactoryDraft'
import { VersionHistoryDialog } from './VersionHistoryDialog'

/** Leaves the factory's own page once it is gone; anywhere else the list redraws by itself. */
function leaveIfOpen(factoryId: string): void {
  const route = parseHash(window.location.hash)
  if (route.page === 'factory' && route.id === factoryId) navigate({ page: 'factories' })
}

/**
 * Everything that can be done to a factory besides running and editing it, in one order and with one set of words: the sidebar, the
 * cards and the factory's own page show this same menu (ADR-0177). `dialog` must be rendered once by the caller. With the open editor's
 * `draft`, what is on screen is saved first, so a copy or an export never misses the last change.
 */
export function useFactoryMenu(factory: Factory, draft?: FactoryDraft): { items: MenuItem[]; dialog: ReactNode } {
  const saveTemplate = useSaveAsTemplate()
  const [versionsOpen, setVersionsOpen] = useState(false)
  const settled = async (): Promise<void> => {
    if (draft) await draft.saveNow()
  }

  const saveIntoProject = async (): Promise<void> => {
    try {
      await settled()
      const { file, created } = await api.factories.exportToProject(factory.id)
      toast.success(created ? 'Saved in the project folder' : 'Project file updated', `${file}. Commit it with your code to share this factory.`)
    } catch (error) {
      toast.error('Could not save in the project folder', errorMessage(error))
    }
  }

  const items: MenuItem[] = [
    { id: 'rename', label: 'Rename…', icon: 'edit', onSelect: () => void renameFactory(factory, draft) },
    {
      id: 'pin',
      label: factory.pinned ? 'Unpin' : 'Pin to top',
      icon: 'pin',
      onSelect: () => (draft ? draft.update((f) => ({ ...f, pinned: !f.pinned })) : void togglePin(factory))
    },
    {
      id: 'duplicate',
      label: 'Duplicate',
      icon: 'copy',
      separated: true,
      onSelect: () => void settled().then(() => duplicateFactory(factory.id)).then((copy) => (copy && draft ? navigate({ page: 'factory', id: copy.id, tab: 'task' }) : undefined))
    },
    { id: 'copy', label: 'Copy to another project…', icon: 'folder', onSelect: () => void settled().then(() => useTree.getState().setCopying(factory.id)) },
    { id: 'template', label: 'Save as template…', icon: 'grid', onSelect: () => void settled().then(() => saveTemplate.start(draft?.factory ?? factory)) },
    { id: 'export', label: 'Export to a file…', icon: 'download', separated: true, onSelect: () => void settled().then(() => exportFactory(factory.id)) },
    {
      id: 'project-file',
      label: 'Save in the project folder',
      icon: 'download',
      description: 'As a file in .factory/flows, to commit and share',
      onSelect: () => void saveIntoProject()
    },
    { id: 'versions', label: 'Earlier versions…', icon: 'history', separated: true, onSelect: () => void settled().then(() => setVersionsOpen(true)) },
    { id: 'runs', label: 'Clean up runs…', icon: 'history', onSelect: () => cleanUpRuns({ factoryId: factory.id }) },
    { id: 'archive', label: 'Archive', icon: 'archive', separated: true, onSelect: () => void archiveFactory(factory, true).then((done) => (done ? leaveIfOpen(factory.id) : undefined)) },
    { id: 'delete', label: 'Delete…', icon: 'trash', danger: true, separated: true, onSelect: () => void deleteFactory(factory).then((gone) => (gone ? leaveIfOpen(factory.id) : undefined)) }
  ]

  const dialog = (
    <>
      {saveTemplate.dialog}
      {versionsOpen ? <VersionHistoryDialog factory={draft?.factory ?? factory} open onClose={() => setVersionsOpen(false)} onRestored={() => draft?.reload()} /> : null}
    </>
  )
  return { items, dialog }
}
