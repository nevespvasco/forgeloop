import { useState } from 'react'
import { Breadcrumb } from '@nevespvasco/dark-ui-kit'
import type { Project } from '@shared/domain'
import { Button, IconButton } from '@/components/Button'
import { Menu } from '@/components/Menu'
import { RunAppButton } from '@/features/projects/RunAppButton'
import { useSaveAsTemplate } from '@/features/templates/useSaveAsTemplate'
import { navigate, routeHref } from '@/lib/router'
import type { Readiness } from '@/lib/factoryFlow'
import { useTree } from '@/state/tree'
import { archiveFactory, cleanUpRuns, deleteFactory, duplicateFactory, exportFactory, renameFactory } from '../factoryActions'
import type { FactoryDraft } from '../useFactoryDraft'
import { VersionHistoryDialog } from '../VersionHistoryDialog'
import { SaveIndicator } from './SaveIndicator'

interface Props {
  draft: FactoryDraft
  project: Project | undefined
  /** What a run still needs, or undefined while the factory loads. */
  ready: Readiness | undefined
  /** The settings drawer is open. */
  settingsOpen: boolean
  onRun(): void
}

/** The trail, the name, the autosave state and the factory's actions. The tabs sit below it. */
export function WorkspaceHeader({ draft, project, ready, settingsOpen, onRun }: Props) {
  const { factory } = draft
  const saveTemplate = useSaveAsTemplate()
  const [versionsOpen, setVersionsOpen] = useState(false)
  if (!factory) return null
  const id = factory.id
  const trail = [
    { id: 'factories', label: 'Factories', href: routeHref({ page: 'factories' }) },
    ...(project ? [{ id: 'project', label: project.name, href: routeHref({ page: 'projects', id: project.id }) }] : []),
    { id: 'factory', label: factory.name }
  ]
  return (
    <header className="workspace__header">
      <Breadcrumb items={trail} className="workspace__crumbs" />
      <div className="workspace__title-row">
        <h1 className="workspace__title truncate">{factory.name}</h1>
        <IconButton icon="edit" size="sm" label="Rename factory" onClick={() => void renameFactory(factory, draft)} />
        {saveTemplate.dialog}
        <VersionHistoryDialog factory={factory} open={versionsOpen} onClose={() => setVersionsOpen(false)} onRestored={draft.reload} />
        <SaveIndicator draft={draft} />
        <span className="spacer" />
        <IconButton icon="sliders" size="sm" label="Factory settings: safety, budget and schedule" active={settingsOpen} onClick={() => navigate({ page: 'factory', id, tab: 'safety' })} />
        {project ? <RunAppButton project={project} /> : null}
        <IconButton icon="pin" size="sm" label={factory.pinned ? 'Unpin factory' : 'Pin factory'} active={factory.pinned} onClick={() => draft.update((f) => ({ ...f, pinned: !f.pinned }))} />
        <span className="workspace__run" title={ready && !ready.ready ? `Not ready: ${ready.missing.join(', ')}` : undefined}>
          <Button size="sm" variant="primary" icon="play" disabled={!ready?.ready} aria-describedby={ready && !ready.ready ? 'workspace-run-missing' : undefined} onClick={onRun}>
            Run
          </Button>
          {ready && !ready.ready ? <span id="workspace-run-missing" className="sr-only">Not ready: {ready.missing.join(', ')}.</span> : null}
        </span>
        <Menu
          iconOnly
          size="sm"
          align="end"
          label="Factory actions"
          items={[
            { id: 'duplicate', label: 'Duplicate', icon: 'copy', onSelect: () => void draft.saveNow().then(() => duplicateFactory(factory.id)).then((copy) => copy && navigate({ page: 'factory', id: copy.id, tab: 'task' })) },
            { id: 'copy', label: 'Copy to project…', icon: 'folder', onSelect: () => useTree.getState().setCopying(factory.id) },
            { id: 'template', label: 'Save as template…', icon: 'grid', onSelect: () => void draft.saveNow().then(() => saveTemplate.start(draft.factory ?? factory)) },
            { id: 'export', label: 'Export to file…', icon: 'download', onSelect: () => void draft.saveNow().then(() => exportFactory(factory.id)) },
            { id: 'versions', label: 'Version history…', icon: 'history', onSelect: () => void draft.saveNow().then(() => setVersionsOpen(true)) },
            { id: 'runs', label: 'Clean up runs…', icon: 'history', onSelect: () => cleanUpRuns({ factoryId: factory.id }) },
            { id: 'archive', label: 'Archive', icon: 'archive', separated: true, onSelect: () => void archiveFactory(factory, true).then((done) => done && navigate({ page: 'factories' })) },
            { id: 'delete', label: 'Delete…', icon: 'trash', danger: true, separated: true, onSelect: () => void deleteFactory(factory).then((gone) => gone && navigate({ page: 'factories' })) }
          ]}
        />
      </div>
    </header>
  )
}
