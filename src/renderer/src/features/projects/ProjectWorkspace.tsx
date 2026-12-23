import { Breadcrumb } from 'aifactory-ui'
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { Project } from '@shared/domain'
import { Button } from '@/components/Button'
import { EmptyState } from '@/components/EmptyState'
import { Icon } from '@/components/Icon'
import { Menu } from '@/components/Menu'
import { Tabs, tabPanelProps, type TabItem } from '@/components/Tabs'
import { GitPanel } from '@/features/factories/GitPanel'
import { useDocumentTitle } from '@/lib/hooks'
import { navigate, routeHref, type ProjectTab } from '@/lib/router'
import { useCatalog } from '@/state/catalog'
import { newFactoryInProject } from './projectActions'
import { discardProjectEdits, editProject, projectProblem, saveProjectEdits, useProjectGuard, useProjectDrafts, type ProjectEdits } from './projectDraft'
import { ProjectFactories } from './ProjectFactories'
import { ProjectFilesTab } from './ProjectFilesTab'
import { projectMenuItems } from './projectMenu'
import { ProjectSettings } from './ProjectSettings'
import { RunAppButton, WithRunApp } from './RunAppButton'
import '@/features/factories/factories.css'
import '@/features/factories/workspace/workspace.css'
import './projects.css'

const TABS: readonly TabItem<ProjectTab>[] = [
  { id: 'factories', label: 'Factories' },
  { id: 'files', label: 'Files' },
  { id: 'settings', label: 'Settings' },
  { id: 'git', label: 'Git' }
]

/** Only there while something is unsaved, on every tab, so a change made on one is never forgotten on another. */
function SaveBar({ draft }: { draft: Project }) {
  const [saving, setSaving] = useState(false)
  const problem = projectProblem(draft)
  const save = async (): Promise<void> => {
    setSaving(true)
    await saveProjectEdits(draft.id)
    setSaving(false)
  }
  return (
    <div className="save-bar" role="region" aria-label="Unsaved changes">
      <Icon name="alert" size={16} />
      <span role="status"><strong>Unsaved changes.</strong> {problem ?? 'Factories use them once you save.'}</span>
      <span className="spacer" />
      <Button size="sm" disabled={saving} onClick={() => discardProjectEdits(draft.id)}>Discard changes</Button>
      <Button size="sm" variant="primary" disabled={problem !== undefined} loading={saving} onClick={() => void save()}>Save project</Button>
    </div>
  )
}

export function ProjectWorkspace({ project, tab }: { project: Project; tab: ProjectTab }) {
  useDocumentTitle(`${project.name} · Forgeloop`)
  useProjectGuard(project.id)
  const edits = useProjectDrafts((s) => s.edits[project.id])
  const draft = useMemo<Project>(() => ({ ...project, ...edits }), [project, edits])
  const dirty = edits !== undefined
  const factories = useCatalog((s) => s.factories.data)
  const using = useMemo(() => factories.filter((f) => f.projectId === project.id && f.archivedAt === undefined), [factories, project.id])

  // Files change on disk while the page is open: the refresh button and coming back to the window re-read them.
  const [revision, setRevision] = useState(0)
  const refresh = useCallback((): void => setRevision((n) => n + 1), [])
  useEffect(() => {
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [refresh])

  const set = (patch: ProjectEdits): void => editProject(project.id, patch)

  return (
    <div className="page page--fill workspace">
      <header className="workspace__header">
        <Breadcrumb className="workspace__crumbs" items={[{ id: 'projects', label: 'Projects', href: routeHref({ page: 'projects' }) }, { id: 'project', label: project.name }]} />
        <div className="workspace__title-row">
          <h1 className="workspace__title truncate">{project.name}</h1>
          <span className="spacer" />
          <WithRunApp project={project}>
            {(app) => (
              <>
                <RunAppButton app={app} />
                {using.length > 0 || tab !== 'factories' ? (
                  <Button size="sm" icon="plus" variant={dirty ? 'secondary' : 'primary'} onClick={() => newFactoryInProject(project)}>New factory</Button>
                ) : null}
                <Menu
                  iconOnly
                  size="sm"
                  align="end"
                  label="Project actions"
                  items={[...app.items, ...projectMenuItems(project).filter((item) => item.id !== 'new').map((item, i) => (i === 0 ? { ...item, separated: true } : item))]}
                />
                {app.dialogs}
              </>
            )}
          </WithRunApp>
        </div>
      </header>
      <div className="workspace__tabs">
        <Tabs label="Project sections" idPrefix="project" tabs={TABS} value={tab} onChange={(next) => navigate({ page: 'projects', id: project.id, tab: next })} />
      </div>
      {dirty ? <SaveBar draft={draft} /> : null}
      <div className="workspace__panel" {...tabPanelProps('project', tab)}>
        <div className="tab-scroll" key={tab}>
          <div className="setup-tab">
            {tab === 'factories' ? <ProjectFactories project={project} factories={using} /> : null}
            {tab === 'files' ? <ProjectFilesTab draft={draft} setContext={(patch) => set({ context: { ...draft.context, ...patch } })} revision={revision} onRefresh={refresh} /> : null}
            {tab === 'settings' ? <ProjectSettings draft={draft} set={set} /> : null}
            {tab === 'git' ? <GitPanel projectPath={project.path} revision={revision} onChanged={refresh} /> : null}
          </div>
        </div>
      </div>
    </div>
  )
}

export function MissingProject() {
  return (
    <div className="page">
      <EmptyState icon="folder" title="That project is gone" description="It may have been archived or deleted.">
        <Button variant="primary" onClick={() => navigate({ page: 'projects' })}>Back to projects</Button>
      </EmptyState>
    </div>
  )
}
