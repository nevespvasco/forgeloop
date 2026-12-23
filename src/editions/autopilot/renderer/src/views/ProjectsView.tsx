import { useState } from 'react'
import { EmptyState } from 'aifactory-ui'
import { FolderGit2 } from 'lucide-react'
import { sourceLabel } from '@autopilot/shared/source-label'
import { api } from '../api'
import { Button, ErrorNote, Loading, Page, PageHead, Status } from '../components/ui'
import { errorText, useLoad } from '../hooks'
import type { Route } from '../lib/route'
import { ProjectPage } from './setup/ProjectPage'

/** The projects Autopilot knows, and the page of the one that is open (ADR-0178). */
export function ProjectsView({ route, go, setUnsaved, onChanged }: { route: Extract<Route, { view: 'projects' }>; go(route: Route): void; setUnsaved(dirty: boolean): void; onChanged(): void }) {
  const board = useLoad(() => api.work.board())
  const [problem, setProblem] = useState<string | undefined>()
  const [adding, setAdding] = useState(false)
  const projects = board.data?.projects ?? []
  const open = projects.find((p) => p.id === route.projectId)

  if (open) return <ProjectPage key={open.id} project={open} tab={route.tab} go={go} setUnsaved={setUnsaved} onChanged={() => { void board.reload(); onChanged() }} />

  const add = async (): Promise<void> => {
    setAdding(true)
    try {
      const path = await api.project.pickDirectory()
      if (!path) return
      const card = await api.setup.addProject(path)
      setProblem(undefined)
      onChanged()
      go({ view: 'projects', projectId: card.id })
    } catch (error) {
      setProblem(errorText(error))
    } finally {
      setAdding(false)
    }
  }
  const addButton = <Button variant="primary" loading={adding} onClick={() => void add()}>Add a project</Button>

  return (
    <Page>
      <PageHead title="Projects" actions={projects.length ? addButton : undefined} />
      {problem ? <ErrorNote title="Could not add the project" onDismiss={() => setProblem(undefined)}>{problem}</ErrorNote> : null}
      {board.error ? <ErrorNote title="Could not read the projects" onRetry={() => void board.reload()}>{board.error}</ErrorNote> : null}
      {!board.data && !board.error ? <Loading label="Loading the projects" /> : null}
      {board.data && projects.length === 0 ? <EmptyState className="ap-empty" icon={<FolderGit2 />} title="No projects yet" description="A project is a folder with a git repository. Each has its own tasks, branches and rules." action={addButton} /> : null}
      {projects.length ? (
        <ul className="ap-panel ap-tasks" aria-label="Projects">
          {projects.map((p) => (
            <li key={p.id} className="ap-item">
              <div className="ap-item__text">
                <span className="ap-item__label">{p.name}</span>
                <span className="ap-item__hint">{p.path} · tasks from {sourceLabel(p.source)}</span>
              </div>
              <div className="ap-item__control">
                <Status tone={p.enabled ? 'success' : p.ready ? 'neutral' : 'warning'}>{p.enabled ? 'On' : p.ready ? 'Off' : 'Setup not finished'}</Status>
                <Button aria-label={`${p.ready ? 'Open' : 'Set up'} ${p.name}`} onClick={() => go({ view: 'projects', projectId: p.id })}>{p.ready ? 'Open' : 'Set up'}</Button>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </Page>
  )
}
