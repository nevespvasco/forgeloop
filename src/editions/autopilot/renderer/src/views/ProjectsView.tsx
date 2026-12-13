import { useState } from 'react'
import { Button, ContextWindow, CostWaterfall, EmptyState, FlowBuilder, type FlowStep } from '@nevespvasco/dark-ui-kit'
import { sourceLabel } from '@autopilot/shared/source-label'
import { Bot, CheckCheck, ClipboardList, Code2, GitBranch, GitMerge, GitPullRequest, Workflow } from 'lucide-react'
import { api } from '../api'
import { errorText, useLoad } from '../hooks'
import { contextOf, costStepsOf } from '../lib/cost'
import { ProjectSetup } from './setup/ProjectSetup'

/** The fixed spine every task follows (ADR-0094), drawn with the kit's flow canvas so the person sees what will happen. */
const SPINE: FlowStep[] = [
  { id: 'take', icon: <ClipboardList />, title: 'Take the task', subtitle: 'Ready and assigned to you', kind: 'Intake', description: 'Moves it to the "work started" state.' },
  { id: 'worktree', icon: <GitBranch />, title: 'Make a worktree', subtitle: 'From the integration branch', kind: 'Git', description: 'Filtered .env, detected install. Never your project folder.' },
  { id: 'build', icon: <Code2 />, title: 'Plan and implement', subtitle: 'Model, tier chosen per step', kind: 'Agent', description: 'Project skills first.' },
  { id: 'verify', icon: <Workflow />, title: 'Verify until clean', subtitle: 'Your tests plus the reviews the task needs', kind: 'Loop', description: 'Security, architecture, design, UI, data, API, performance, dependencies.' },
  { id: 'pr', icon: <GitPullRequest />, title: 'Open the pull request', subtitle: 'Into the integration branch', kind: 'Pull request', description: 'Plan in the body, reviewers when checks pass.' },
  { id: 'ci', icon: <CheckCheck />, title: 'Follow the checks', subtitle: 'Fix until green or blocked', kind: 'CI', description: 'At most the number of attempts you set.' },
  { id: 'merge', icon: <GitMerge />, title: 'Merge', subtitle: 'After an approval, or on its own in a solo project', kind: 'Merge', description: 'Green recorded checks, resolved threads, no open topic. Never production.' },
  { id: 'back', icon: <Bot />, title: 'Write back', subtitle: 'State, follow-ups, worktree removed', kind: 'Tracker', description: 'The task ends here.' }
]

/** `focus` opens that project's setup, as when the command menu chose it. */
export function ProjectsView({ onChanged, focus }: { onChanged(): void; focus?: string | undefined }) {
  const board = useLoad(() => api.work.board())
  const [selected, setSelected] = useState<string | undefined>(focus)
  const [problem, setProblem] = useState<string | undefined>()

  const add = async (): Promise<void> => {
    try {
      const path = await api.project.pickDirectory()
      if (!path) return
      const card = await api.setup.addProject(path)
      setProblem(undefined)
      await board.reload()
      setSelected(card.id)
      onChanged()
    } catch (error) {
      setProblem(errorText(error))
    }
  }

  const projects = board.data?.projects ?? []
  const chosen = projects.find((p) => p.id === selected)

  return (
    <>
      <header className="ap-head">
        <h1>Projects</h1>
        <Button variant="primary" size="sm" onClick={() => void add()}>Add a project</Button>
      </header>
      {problem ? <p role="alert" className="ap-card">{problem}</p> : null}
      {board.loading ? <p className="ap-muted" role="status">Loading…</p> : null}
      {board.error ? <p role="alert" className="ap-card">Could not read the projects: {board.error}</p> : null}
      {!board.loading && projects.length === 0 ? <EmptyState title="No projects yet" description="A project is a folder with a git repository. Each one has its own tasks, branches and rules." /> : null}
      <ul className="ap-list" aria-label="Projects">
        {projects.map((p) => (
          <li key={p.id} className="ap-card">
            <div className="ap-row">
              <strong>{p.name}</strong>
              <span className="ap-code">{p.path}</span>
              <span className="ap-faint">{sourceLabel(p.source)} · {p.enabled ? 'on' : 'off'}{p.ready ? '' : ' · setup incomplete'}</span>
              <Button size="sm" onClick={() => setSelected(selected === p.id ? undefined : p.id)} aria-expanded={selected === p.id}>{selected === p.id ? 'Close' : 'Set up'}</Button>
            </div>
          </li>
        ))}
      </ul>
      {chosen ? <LastTask key={`last-${chosen.id}`} projectId={chosen.id} runId={lastRunId(board.data?.tasks ?? [], chosen.id)} /> : null}
      {chosen ? <ProjectSetup key={chosen.id} project={chosen} onSaved={() => { void board.reload(); onChanged() }} onRemoved={() => { setSelected(undefined); void board.reload(); onChanged() }} /> : null}
      <section className="ap-card" aria-label="How a task runs">
        <h2>How a task runs</h2>
        <FlowBuilder className="ap-flow" title="Every task" steps={SPINE} hint="The middle is chosen per task; the steps around it never change." canvasHeight={SPINE.length * 146} labels={{ run: 'Preview', running: 'Previewing' }} />
      </section>
    </>
  )
}

/** The run of the project's most recently touched task that has one. */
function lastRunId(tasks: readonly { projectId: string; runId?: string | undefined; updatedAt: number }[], projectId: string): string | undefined {
  return tasks.filter((t) => t.projectId === projectId && t.runId).sort((a, b) => b.updatedAt - a.updatedAt)[0]?.runId
}

/** What the project's latest task cost, step by step, and what filled the model's window at its last step. */
function LastTask({ projectId, runId }: { projectId: string; runId: string | undefined }) {
  const run = useLoad(async () => (runId ? api.runs.get(runId) : null), [projectId, runId])
  if (!runId) return <section className="ap-card ap-muted" aria-label="Last task">No task has run in this project yet.</section>
  if (run.loading) return <p className="ap-muted" role="status">Loading the last task…</p>
  if (run.error) return <p role="alert" className="ap-card">Could not read the last task: {run.error}</p>
  const steps = costStepsOf(run.data ?? undefined)
  const context = contextOf(run.data ?? undefined)
  return (
    <section className="ap-cost-pair" aria-label="Last task">
      <CostWaterfall title="Last task" subtitle={run.data?.factory.name} steps={steps} autoPlay={false} live={run.data?.status === 'running'} emptyLabel="No step has run yet." />
      {context?.limit ? (
        <ContextWindow title="What the model saw last" model={{ name: context.model }} categories={context.categories} limit={context.limit} warnAt={0.8} showAction={false} />
      ) : (
        <section className="ap-card ap-context">
          <h2>What the model saw last</h2>
          <p className="ap-muted">{context ? `${context.model} did not report the size of its window.` : 'No model step has recorded its prompt yet.'}</p>
        </section>
      )}
    </section>
  )
}
