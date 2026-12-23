import { useCallback, useEffect, useMemo, useState } from 'react'
import type { Project } from '@shared/domain'
import { Button } from '@/components/Button'
import { EmptyState } from '@/components/EmptyState'
import { Icon } from '@/components/Icon'
import { Menu } from '@/components/Menu'
import { PageHeader } from '@/components/PageHeader'
import { Tabs, tabPanelProps, type TabItem } from '@/components/Tabs'
import { GitPanel } from '@/features/factories/GitPanel'
import { useDocumentTitle } from '@/lib/hooks'
import { navigate, type ProjectTab } from '@/lib/router'
import { useCatalog } from '@/state/catalog'
import { newFactoryInProject } from './projectActions'
import { discardProjectEdits, editProject, projectProblem, saveProjectEdits, useProjectGuard, useProjectDrafts, type ProjectEdits } from './projectDraft'
import { ProjectFactories } from './ProjectFactories'
import { ProjectFilesTab } from './ProjectFilesTab'
import { projectMenuItems } from './projectMenu'
import { ProjectSettings } from './ProjectSettings'
import { RunAppButton, WithRunApp } from './RunAppButton'
import '@/features/factories/factories.css'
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
    <div className="pane__foot save-bar" role="region" aria-label="Unsaved changes">
      <Icon name="alert" size={16} />
      <span role="status"><strong>Unsaved changes.</strong> {problem ?? 'Factories use them once you save.'}</span>
      <span className="spacer" />
      <Button disabled={saving} onClick={() => discardProjectEdits(draft.id)}>Discard changes</Button>
      <Button variant="primary" disabled={problem !== undefined} loading={saving} onClick={() => void save()}>Save project</Button>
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
    <div className="page">
      <PageHeader
        title={project.name}
        parent={{ label: 'Projects', to: { page: 'projects' } }}
        actions={
          <WithRunApp project={project}>
            {(app) => (
              <>
                <RunAppButton app={app} />
                <Menu
                  iconOnly
                  align="end"
                  label="Project actions"
                  items={[...app.items, ...projectMenuItems(project).filter((item) => item.id !== 'new').map((item, i) => (i === 0 ? { ...item, separated: true } : item))]}
                />
                {using.length > 0 || tab !== 'factories' ? (
                  <Button icon="plus" variant={dirty ? 'secondary' : 'primary'} onClick={() => newFactoryInProject(project)}>New factory</Button>
                ) : null}
                {app.dialogs}
              </>
            )}
          </WithRunApp>
        }
      >
        <Tabs label="Project sections" idPrefix="project" tabs={TABS} value={tab} onChange={(next) => navigate({ page: 'projects', id: project.id, tab: next })} />
      </PageHeader>
      <div className="project-panel" key={tab} {...tabPanelProps('project', tab)}>
        {tab === 'factories' ? <ProjectFactories project={project} factories={using} /> : null}
        {tab === 'files' ? <ProjectFilesTab draft={draft} setContext={(patch) => set({ context: { ...draft.context, ...patch } })} revision={revision} onRefresh={refresh} /> : null}
        {tab === 'settings' ? <div className="page__body"><ProjectSettings draft={draft} set={set} /></div> : null}
        {tab === 'git' ? <div className="page__body project-git"><GitPanel projectPath={project.path} revision={revision} onChanged={refresh} /></div> : null}
      </div>
      {dirty ? <SaveBar draft={draft} /> : null}
    </div>
  )
}

export function MissingProject() {
  return (
    <div className="page">
      <PageHeader title="Project" parent={{ label: 'Projects', to: { page: 'projects' } }} />
      <EmptyState icon="folder" title="That project is gone" description="It may have been archived or deleted.">
        <Button variant="primary" onClick={() => navigate({ page: 'projects' })}>Back to projects</Button>
      </EmptyState>
    </div>
  )
}
