import { useState } from 'react'
import { Breadcrumb } from '@nevespvasco/dark-ui-kit'
import type { Project } from '@shared/domain'
import { Button, IconButton } from '@/components/Button'
import type { MenuItem } from '@/components/Menu'
import { Menu } from '@/components/Menu'
import { RunAppButton, WithRunApp, type RunApp } from '@/features/projects/RunAppButton'
import { useSaveAsTemplate } from '@/features/templates/useSaveAsTemplate'
import { api } from '@/api'
import { errorMessage } from '@/lib/errors'
import { toast } from '@/state/toasts'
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
export function WorkspaceHeader(props: Props) {
  const { project } = props
  return project ? <WithRunApp project={project}>{(app) => <HeaderBody {...props} app={app} />}</WithRunApp> : <HeaderBody {...props} app={undefined} />
}

function HeaderBody({ draft, project, ready, onRun, app }: Props & { app: RunApp | undefined }) {
  const { factory } = draft
  const saveTemplate = useSaveAsTemplate()
  const [versionsOpen, setVersionsOpen] = useState(false)
  if (!factory) return null
  const id = factory.id
  const saveIntoProject = async (): Promise<void> => {
    try {
      await draft.saveNow() // export what is on screen, not an older saved copy
      const { file, created } = await api.factories.exportToProject(id)
      toast.success(created ? 'Saved into the project' : 'Project file updated', `${file}. Commit it with your code to share this workflow.`)
    } catch (error) {
      toast.error('Could not save into the project', errorMessage(error))
    }
  }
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
        {app ? <RunAppButton app={app} /> : null}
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
            { id: 'settings', label: 'Factory settings…', icon: 'sliders', description: 'Budget, safety, agents and schedule', onSelect: () => navigate({ page: 'factory', id, tab: 'safety' }) },
            { id: 'pin', label: factory.pinned ? 'Unpin from the sidebar' : 'Pin to the sidebar', icon: 'pin', onSelect: () => draft.update((f) => ({ ...f, pinned: !f.pinned })) },
            ...(app ? app.items.map((item, i) => (i === 0 ? { ...item, separated: true } : item)) : []),
            { id: 'duplicate', label: 'Duplicate', icon: 'copy', separated: true, onSelect: () => void draft.saveNow().then(() => duplicateFactory(factory.id)).then((copy) => copy && navigate({ page: 'factory', id: copy.id, tab: 'task' })) },
            { id: 'copy', label: 'Copy to project…', icon: 'folder', onSelect: () => useTree.getState().setCopying(factory.id) },
            { id: 'template', label: 'Save as template…', icon: 'grid', onSelect: () => void draft.saveNow().then(() => saveTemplate.start(draft.factory ?? factory)) },
            { id: 'export', label: 'Export to file…', icon: 'download', onSelect: () => void draft.saveNow().then(() => exportFactory(factory.id)) },
            { id: 'project-file', label: 'Save into the project folder', icon: 'download', description: 'As .factory/flows/<name>.flow.json, to commit and share', disabled: !factory.context.projectPath, onSelect: () => void saveIntoProject() },
            { id: 'versions', label: 'Version history…', icon: 'history', onSelect: () => void draft.saveNow().then(() => setVersionsOpen(true)) },
            { id: 'runs', label: 'Clean up runs…', icon: 'history', onSelect: () => cleanUpRuns({ factoryId: factory.id }) },
            { id: 'archive', label: 'Archive', icon: 'archive', separated: true, onSelect: () => void archiveFactory(factory, true).then((done) => done && navigate({ page: 'factories' })) },
            { id: 'delete', label: 'Delete…', icon: 'trash', danger: true, separated: true, onSelect: () => void deleteFactory(factory).then((gone) => gone && navigate({ page: 'factories' })) }
          ]}
        />
        {app?.dialogs}
      </div>
    </header>
  )
}
