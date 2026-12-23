import { useState } from 'react'
import { EmptyState, SegmentedControl, type DropdownMenuEntry } from 'aifactory-ui'
import { Circle, CircleCheck } from 'lucide-react'
import type { ProjectCard, WorkBoard } from '@autopilot/shared/api'
import type { TaskRow } from '@autopilot/shared/types'
import { sourceLabel } from '@autopilot/shared/source-label'
import { api } from '../api'
import { errorText, useLoad, type Loadable } from '../hooks'
import type { Route } from '../lib/route'
import { startSteps } from '../lib/start'
import { describeEvaluation, describeFailurePattern, evaluationNotes, groupOf, httpsLink, momentOf, nextAction, shownId, statusOf, taskActions, WORK_GROUPS, workGroups } from '../lib/work'
import { StopTaskDialog } from '../components/StopTask'
import { Button, ErrorNote, LinkButton, Loading, MoreMenu, Page, PageHead, Section, Status } from '../components/ui'

const ALL = 'all'

/** Every task of every project, grouped by who has to move next (ADR-0178). A task opens on its own page. */
export function WorkView({ board, go }: { board: Loadable<WorkBoard>; go(route: Route): void }) {
  const [looking, setLooking] = useState(false)
  const [problem, setProblem] = useState<string | undefined>()
  const [project, setProject] = useState(ALL)
  const [stopping, setStopping] = useState<TaskRow | undefined>()
  // The same failure in several runs, read again when the board changes (ADR-0124). A ledger that cannot be read hides this part, nothing else.
  const failures = useLoad(() => api.failures.patterns(), [board.data?.tasks])

  const data = board.data
  if (!data) {
    return (
      <Page>
        <PageHead title="Work" />
        {board.error ? <ErrorNote title="Could not read the tasks" onRetry={() => void board.reload()}>{board.error}</ErrorNote> : <Loading label="Loading the tasks" />}
      </Page>
    )
  }

  const look = async (): Promise<void> => {
    setLooking(true)
    try {
      await api.work.evaluateNow()
      setProblem(undefined)
      await board.reload()
    } catch (error) {
      setProblem(errorText(error))
    } finally {
      setLooking(false)
    }
  }

  const running = data.projects.some((p) => p.enabled)
  const chosen = data.projects.some((p) => p.id === project) ? project : ALL
  const { groups, hidden } = workGroups(chosen === ALL ? data.tasks : data.tasks.filter((t) => t.projectId === chosen))
  const shown = WORK_GROUPS.filter((g) => groups[g.id].length > 0)
  const notes = evaluationNotes(data.evaluation, data.projects, data.paused)
  const lookButton = <Button variant="primary" loading={looking} disabled={data.paused} onClick={() => void look()}>Look for tasks now</Button>

  return (
    <Page>
      <PageHead title="Work" context={running && !data.paused ? describeEvaluation(data.evaluation) : undefined} actions={running ? lookButton : undefined} />
      {problem ? <ErrorNote onDismiss={() => setProblem(undefined)}>{problem}</ErrorNote> : null}
      {board.error ? <ErrorNote title="This list may be out of date" onRetry={() => void board.reload()}>{board.error}</ErrorNote> : null}
      {!running ? <GetStarted projects={data.projects} go={go} /> : null}
      {data.projects.length > 1 && data.tasks.length > 0 ? (
        <div className="ap-filter">
          <SegmentedControl aria-label="Project" size="sm" value={chosen} onValueChange={setProject} options={[{ value: ALL, label: 'All projects' }, ...data.projects.map((p) => ({ value: p.id, label: p.name }))]} />
        </div>
      ) : null}
      {shown.map((g) => (
        <Section key={g.id} title={<>{g.label} <span className="ap-count">{groups[g.id].length + (g.id === 'done' ? hidden : 0)}</span></>} hint={g.hint || undefined}>
          <ul className="ap-tasks">
            {groups[g.id].map((row) => (
              <TaskLine
                key={`${row.projectId}/${row.taskId}`}
                row={row}
                project={data.projects.find((p) => p.id === row.projectId)}
                showProject={chosen === ALL && data.projects.length > 1}
                paused={data.paused}
                onOpen={() => go({ view: 'work', task: { projectId: row.projectId, taskId: row.taskId } })}
                onStop={() => setStopping(row)}
                onChanged={board.reload}
              />
            ))}
          </ul>
          {g.id === 'done' && hidden > 0 ? (
            <p className="ap-panel__foot">{hidden} older finished {hidden === 1 ? 'task is' : 'tasks are'} not shown. They stay in <button type="button" className="ap-link" onClick={() => go({ view: 'usage' })}>Usage</button>.</p>
          ) : null}
        </Section>
      ))}
      {running && shown.length === 0 ? (
        <EmptyState className="ap-empty" variant="bare" title="No tasks yet" description="Ready tasks assigned to you appear here when they are taken." />
      ) : null}
      {running && notes.length > 0 ? (
        <Section title="Why some tasks have not started">
          <ul className="ap-notes">{notes.map((n) => <li key={n}>{n}</li>)}</ul>
        </Section>
      ) : null}
      {running ? <ProjectsOff projects={data.projects.filter((p) => !p.enabled)} go={go} /> : null}
      {failures.data && failures.data.length > 0 ? (
        <Section title="The same failure keeps coming back" hint="Worth fixing once in the project, so it stops costing every task.">
          <ul className="ap-notes">
            {failures.data.slice(0, 5).map((pattern) => {
              const { title, detail } = describeFailurePattern(pattern)
              return (
                <li key={pattern.signature}>
                  <strong>{title}</strong>, in {pattern.runs.length} runs
                  <span>{detail}</span>
                </li>
              )
            })}
          </ul>
        </Section>
      ) : null}
      <StopTaskDialog task={stopping} source={data.projects.find((p) => p.id === stopping?.projectId)?.source} onClose={() => setStopping(undefined)} onStopped={board.reload} />
    </Page>
  )
}

/** One task: its state, the whole reason in plain text (it can hold a tracker's words), the one action it needs and the rest under ⋯. */
function TaskLine({ row, project, showProject, paused, onOpen, onStop, onChanged }: { row: TaskRow; project: ProjectCard | undefined; showProject: boolean; paused: boolean; onOpen(): void; onStop(): void; onChanged(): Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | undefined>()
  const status = statusOf(row)
  const next = nextAction(row)
  const pull = httpsLink(row.pullRequestUrl)
  const tracker = httpsLink(row.url)
  const moment = momentOf(row)
  const resume = async (): Promise<void> => {
    setBusy(true)
    try {
      await api.work.resumeTask(row.projectId, row.taskId)
      setProblem(undefined)
      await onChanged()
    } catch (error) {
      setProblem(errorText(error))
    } finally {
      setBusy(false)
    }
  }
  const visit = (url: string) => (): void => void window.open(url, '_blank', 'noopener,noreferrer')
  const more: DropdownMenuEntry[] = [
    { id: 'open', label: 'Open task', onSelect: onOpen },
    ...(pull ? [{ id: 'pull', label: `Open pull request #${row.pullRequest?.number ?? ''}`, onSelect: visit(pull) }] : []),
    ...(tracker && project ? [{ id: 'tracker', label: `Open in ${sourceLabel(project.source)}`, onSelect: visit(tracker) }] : []),
    ...(taskActions(row).stop ? [{ type: 'separator' as const }, { id: 'stop', label: 'Stop task…', danger: true, onSelect: onStop }] : [])
  ]
  return (
    <li className="ap-taskline" data-group={groupOf(row)}>
      <div className="ap-taskline__main">
        <button type="button" className="ap-taskline__title" onClick={onOpen}>{row.title}</button>
        <p className="ap-taskline__meta">
          <Status tone={status.tone} live={row.phase === 'working'}>{status.label}</Status>
          {[shownId(row.taskId), showProject ? project?.name : undefined, row.pullRequest ? `#${row.pullRequest.number}` : undefined, moment].filter(Boolean).map((part) => <span key={part}>{part}</span>)}
        </p>
        {row.reason ? <p className="ap-taskline__reason">{row.reason}</p> : null}
        {row.held && row.phase === 'paused' ? <p className="ap-taskline__reason">This task does not restart by itself.</p> : null}
        {problem ? <p role="alert" className="ap-taskline__problem">{problem}</p> : null}
      </div>
      <div className="ap-taskline__actions">
        {next?.kind === 'resume' ? <Button loading={busy} disabled={paused} title={paused ? 'Resume autonomy first' : undefined} onClick={() => void resume()}>{next.label}</Button> : null}
        {next?.kind === 'pull-request' && pull ? <LinkButton href={pull}>{next.label}</LinkButton> : null}
        <MoreMenu label={`More actions for ${row.title}`} items={more} />
      </div>
    </li>
  )
}

/** Projects that do not run while others do, so a project that takes nothing is not a mystery. */
function ProjectsOff({ projects, go }: { projects: readonly ProjectCard[]; go(route: Route): void }) {
  if (projects.length === 0) return null
  return (
    <Section title="Projects that are off">
      {projects.map((p) => (
        <div className="ap-item" key={p.id}>
          <div className="ap-item__text">
            <span className="ap-item__label">{p.name}</span>
            <span className="ap-item__hint">{p.ready ? 'It takes no tasks until it is switched on.' : 'Its setup is not finished.'}</span>
          </div>
          <div className="ap-item__control"><Button onClick={() => go({ view: 'projects', projectId: p.id })}>{p.ready ? 'Open project' : 'Finish setup'}</Button></div>
        </div>
      ))}
    </Section>
  )
}

/** What is missing before the first task runs by itself, each line with its button. Everything here is read from what is stored: nothing is tested or sent. */
function GetStarted({ projects, go }: { projects: readonly ProjectCard[]; go(route: Route): void }) {
  const facts = useLoad(async () => {
    const [providers, statuses, settings] = await Promise.all([api.providers.list(), api.integrations.status(), api.settings.get()])
    return { providers, statuses, settings }
  }, [projects])
  if (facts.error) return <ErrorNote title="Could not read what is set up" onRetry={() => void facts.reload()}>{facts.error}</ErrorNote>
  if (!facts.data) return <Loading label="Loading what is set up" lines={4} />
  const steps = startSteps({ ...facts.data, projects })
  const next = steps.find((s) => !s.done)
  const left = steps.filter((s) => !s.done).length
  return (
    <Section title={projects.length === 0 ? 'No projects yet' : 'Get started'} hint={`Autopilot takes the tasks assigned to you, does the work and opens the pull request. ${left} ${left === 1 ? 'step' : 'steps'} left before the first one.`}>
      <ol className="ap-steps">
        {steps.map((s) => (
          <li key={s.id} className="ap-item" data-done={s.done || undefined} aria-current={s === next ? 'step' : undefined}>
            <span className="ap-steps__mark" aria-hidden="true">{s.done ? <CircleCheck /> : <Circle />}</span>
            <div className="ap-item__text">
              <span className="ap-item__label">{s.label}{s.done ? <span className="sr-only"> (done)</span> : null}</span>
              {s.done ? null : <span className="ap-item__hint">{s.hint}</span>}
            </div>
            {s.done ? null : <div className="ap-item__control"><Button variant={s === next ? 'primary' : 'secondary'} onClick={() => go(s.route)}>{s.action}</Button></div>}
          </li>
        ))}
      </ol>
    </Section>
  )
}
