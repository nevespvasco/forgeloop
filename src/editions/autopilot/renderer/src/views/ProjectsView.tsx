import { useContext, useState } from 'react'
import { EmptyState } from 'aifactory-ui'
import { FolderGit2 } from 'lucide-react'
import type { WorkBoard } from '@autopilot/shared/api'
import { sourceLabel } from '@autopilot/shared/source-label'
import { api } from '../api'
import { Button, ErrorNote, Frame, Loading, Page, PageHead, State } from '../components/ui'
import { errorText, type Loadable } from '../hooks'
import type { Route } from '../lib/route'
import { ProjectPage } from './setup/ProjectPage'

/** The projects Autopilot knows, with the open one's setup next to the list (ADR-0178). */
export function ProjectsView({ route, visit, board, go, setUnsaved }: { route: Extract<Route, { view: 'projects' }>; visit: number; board: Loadable<WorkBoard>; go(route: Route): void; setUnsaved(dirty: boolean): void }) {
  const { wide } = useContext(Frame)
  const [problem, setProblem] = useState<string | undefined>()
  const [adding, setAdding] = useState(false)
  const projects = board.data?.projects ?? []
  const open = projects.find((p) => p.id === route.projectId) ?? (wide ? projects[0] : undefined)

  const add = async (): Promise<void> => {
    setAdding(true)
    try {
      const path = await api.project.pickDirectory()
      if (!path) return
      const card = await api.setup.addProject(path)
      setProblem(undefined)
      await board.reload()
      go({ view: 'projects', projectId: card.id })
    } catch (error) {
      setProblem(errorText(error))
    } finally {
      setAdding(false)
    }
  }
  const addButton = <Button variant="primary" loading={adding} onClick={() => void add()}>Add a project</Button>

  const head = <PageHead title="Projects" actions={projects.length ? addButton : undefined} />
  const problems = (
    <>
      {problem ? <ErrorNote title="Could not add the project" onDismiss={() => setProblem(undefined)}>{problem}</ErrorNote> : null}
      {board.error ? <ErrorNote title="Could not read the projects" onRetry={() => void board.reload()}>{board.error}</ErrorNote> : null}
    </>
  )
  if (projects.length === 0) {
    return (
      <Page head={head}>
        {problems}
        {!board.data && !board.error ? <Loading label="Loading the projects" /> : null}
        {board.data ? <EmptyState className="ap-empty" variant="bare" icon={<FolderGit2 />} title="No projects yet" description="A project is a folder with a git repository. Each has its own tasks, branches and rules." action={addButton} /> : null}
      </Page>
    )
  }
  return (
    <Page head={head} split>
      {wide || !open ? (
        <div className="ap-list ap-list--short">
          {problems}
          <ul aria-label="Projects">
            {projects.map((p) => (
              <li key={p.id}>
                <button type="button" className="ap-taskrow" aria-label={`${p.ready ? 'Open' : 'Set up'} ${p.name}`} aria-current={p.id === open?.id || undefined} onClick={() => go({ view: 'projects', projectId: p.id })}>
                  <span className="ap-taskrow__title">{p.name}</span>
                  <span className="ap-taskrow__meta"><State tone={p.enabled ? 'success' : p.ready ? 'neutral' : 'warning'}>{p.enabled ? 'On' : p.ready ? 'Off' : 'Setup not finished'}</State><span>{sourceLabel(p.source)}</span></span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {open ? <ProjectPage key={`${open.id}/${visit}`} project={open} paused={board.data?.paused ?? false} tab={route.projectId === open.id ? route.tab : undefined} go={go} setUnsaved={setUnsaved} onChanged={() => void board.reload()} /> : null}
    </Page>
  )
}
