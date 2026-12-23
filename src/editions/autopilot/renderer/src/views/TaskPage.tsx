import { useContext, useEffect, useState, type ReactNode } from 'react'
import { Callout, Combobox, IconButton, Tabs, TabsContent } from 'aifactory-ui'
import { ChevronDown, ChevronUp } from 'lucide-react'
import type { RunEvent } from '@shared/domain'
import type { ProjectCard } from '@autopilot/shared/api'
import { buildTaskReport } from '@autopilot/shared/report'
import { sourceLabel } from '@autopilot/shared/source-label'
import type { TaskRow } from '@autopilot/shared/types'
import { api } from '../api'
import { StopTaskDialog } from '../components/StopTask'
import { Button, DetailHead, ErrorNote, Frame, LinkButton, Loading, MoreMenu, Row, Status, TabBar } from '../components/ui'
import { errorText, useLoad } from '../hooks'
import type { Route } from '../lib/route'
import { groupOf, httpsLink, momentOf, neighbourTask, nowText, orchestrationOf, pageIsLive, resumeLabel, resumeWords, shownId, stagesOf, statusOf, switcherGroups, taskActions } from '../lib/work'
import { TaskCost } from './TaskCost'
import { TaskDiagram } from './TaskDiagram'
import { TaskOverview } from './TaskOverview'

/** One second of the page's own clock: the times tick with it while the task runs. */
function useNow(running: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [running])
  return running ? now : Date.now()
}

type TaskKey = { projectId: string; taskId: string }

const editable = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.getAttribute('role') === 'combobox' || target.closest('[role="listbox"]') !== null)

/** Moves between the tasks of the open task's project without going back to the list (also Alt+↑ and Alt+↓). */
function TaskSwitcher({ tasks, current, onSwitch }: { tasks: readonly TaskRow[]; current: TaskKey; onSwitch(task: TaskKey): void }) {
  const { wide } = useContext(Frame)
  const groups = switcherGroups(tasks, current.projectId)
  const count = groups.reduce((n, g) => n + g.tasks.length, 0)
  const step = (by: 1 | -1): void => {
    const next = neighbourTask(tasks, current, by)
    if (next && next.taskId !== current.taskId) onSwitch({ projectId: next.projectId, taskId: next.taskId })
  }
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (!event.altKey || event.ctrlKey || event.metaKey || editable(event.target)) return
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
      event.preventDefault()
      step(event.key === 'ArrowDown' ? 1 : -1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  // The list next to the task already does this; the keys work with both.
  if (count < 2 || wide) return null
  return (
    <div className="ap-switch" role="group" aria-label="Other tasks of this project">
      <Combobox
        className="ap-switch__find"
        aria-label="Go to another task of this project"
        value={[]}
        onValueChange={(values) => {
          const taskId = values.find((v) => v !== current.taskId)
          if (taskId) onSwitch({ projectId: current.projectId, taskId })
        }}
        options={groups.flatMap((g) => g.tasks.map((t) => ({ value: t.taskId, label: shownId(t.taskId) ?? t.title.slice(0, 60), description: t.title.slice(0, 90), group: `${g.label} (${g.tasks.length})`, avatar: null, disabled: t.taskId === current.taskId })))}
        placeholder="Go to another task"
        emptyText="No task of this project matches."
        hideFooter
      />
      <IconButton aria-label="Previous task (Alt+Up)" title="Previous task (Alt+Up)" aria-keyshortcuts="Alt+ArrowUp" className="btn--icon-md" onClick={() => step(-1)}><ChevronUp /></IconButton>
      <IconButton aria-label="Next task (Alt+Down)" title="Next task (Alt+Down)" aria-keyshortcuts="Alt+ArrowDown" className="btn--icon-md" onClick={() => step(1)}><ChevronDown /></IconButton>
    </div>
  )
}

interface TaskPageProps {
  row: TaskRow | undefined
  wanted: TaskKey
  tasks: readonly TaskRow[]
  project: ProjectCard | undefined
  paused: boolean
  go(route: Route): void
  onChanged(): void
}

/**
 * One task (ADR-0178): what is happening and what to do about it, then the drawing of the whole task, then everything that helps to decide,
 * to follow it or to change its course.
 */
export function TaskPage({ row, wanted, tasks, project, paused, go, onChanged }: TaskPageProps) {
  const { wide } = useContext(Frame)
  const back = wide ? undefined : { label: 'All tasks', onClick: () => go({ view: 'work' }) }
  const onSwitch = (task: TaskKey): void => go({ view: 'work', task })
  if (!row)
    return (
      <article className="ap-detail">
        <DetailHead title={shownId(wanted.taskId) ?? 'Task'} back={back} />
        <ErrorNote>This task is no longer in Autopilot.</ErrorNote>
        <TaskSwitcher tasks={tasks} current={wanted} onSwitch={onSwitch} />
      </article>
    )
  return <OpenTask row={row} tasks={tasks} project={project} paused={paused} go={go} onSwitch={onSwitch} onChanged={onChanged} back={back} />
}

function OpenTask({ row, tasks, project, paused, go, onSwitch, onChanged, back }: Pick<TaskPageProps, 'tasks' | 'project' | 'paused' | 'go' | 'onChanged'> & { row: TaskRow; onSwitch(task: TaskKey): void; back: { label: string; onClick(): void } | undefined }) {
  const run = useLoad(async () => (row.runId ? api.runs.get(row.runId) : null), [row.runId, row.phase])
  const events = useLoad<RunEvent[]>(async () => (row.runId ? api.runs.events(row.runId) : []), [row.runId, row.phase, run.data?.status])
  const config = useLoad(async () => api.setup.get(row.projectId), [row.projectId])
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | undefined>()
  const [stopping, setStopping] = useState(false)
  const live = pageIsLive(row, run.data)
  const now = useNow(live)
  const reloadRun = run.reload
  const reloadEvents = events.reload
  useEffect(() => {
    if (!live) return
    const timer = setInterval(() => {
      void reloadRun()
      void reloadEvents()
    }, 4000)
    return () => clearInterval(timer)
  }, [live, reloadRun, reloadEvents])

  const act = async (what: () => Promise<unknown>): Promise<void> => {
    setBusy(true)
    try {
      await what()
      setProblem(undefined)
      onChanged()
    } catch (error) {
      setProblem(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  const can = taskActions(row)
  const status = statusOf(row)
  const source = project ? sourceLabel(project.source) : ''
  const pull = httpsLink(row.pullRequestUrl)
  const tracker = httpsLink(row.url)
  const integration = config.data?.integrationBranch ?? 'the integration branch'
  const drawn = orchestrationOf({ ...(run.data ? { run: run.data } : {}), task: row, rounds: (events.data ?? []).filter((e) => e.type === 'verification.round'), ...(config.data ? { integrationBranch: config.data.integrationBranch, mergeWithoutApproval: config.data.mergeWithoutApproval } : {}), source }, now)
  const stages = stagesOf(drawn.nodes, row.reason)
  const report = run.data ? buildTaskReport(run.data, events.data ?? []) : undefined
  const stopped = row.phase === 'blocked' || row.phase === 'paused'
  const resume = resumeWords(resumeLabel(row, run.data), config.data?.maxFixAttempts)
  const reading = run.loading && Boolean(row.runId)
  const waitsForBase = row.phase === 'waiting-prerequisite'
  const pullFirst = groupOf(row) === 'needs-you' && !stopped
  const others = (row.waitsFor ?? []).map((id) => tasks.find((t) => t.projectId === row.projectId && t.taskId === id)).filter((t): t is TaskRow => Boolean(t))
  const facts = [shownId(row.taskId), project?.name, row.agentState && source ? `"${row.agentState}" in ${source}` : undefined, momentOf(row)].filter(Boolean).join(' · ')

  return (
    <article className="ap-detail">
        <DetailHead
          title={row.title}
          badge={<Status tone={status.tone} live={row.phase === 'working'}>{status.label}</Status>}
          context={facts}
          back={back}
          actions={
            <>
              {can.stop ? <Button variant="danger" onClick={() => setStopping(true)}>Stop task…</Button> : null}
              {tracker ? <MoreMenu label="More actions for this task" items={[{ id: 'tracker', label: `Open in ${source || 'its own tool'}`, onSelect: () => void window.open(tracker, '_blank', 'noopener,noreferrer') }]} /> : null}
              {pull ? <LinkButton href={pull} variant={pullFirst ? 'primary' : 'secondary'}>Open pull request{row.pullRequest ? ` #${row.pullRequest.number}` : ''}</LinkButton> : null}
              {stopped ? <Button variant="primary" loading={busy} disabled={paused || reading} onClick={() => void act(() => api.work.resumeTask(row.projectId, row.taskId))}>{resume.label}</Button> : null}
            </>
          }
        />
      <TaskSwitcher tasks={tasks} current={row} onSwitch={onSwitch} />

      <section className="ap-now" aria-label="What is happening" data-group={groupOf(row)}>
        {row.needsPerson?.length ? (
          <Callout tone="warning" title="Autopilot will not merge this one: it is yours to decide">{row.reason ?? 'The reviews did not agree at the end. The description of the pull request says what is open.'}</Callout>
        ) : (
          // A stop the app knows is said in plain words, once. The engine's own line is then the first thing under what was tried.
          stopped && report?.stop ? <p className="ap-now__reason"><strong>{report.stop.title}.</strong> {report.stop.next}</p> : <p className="ap-now__reason">{nowText(row, stages, integration)}</p>
        )}
        {stopped && !reading ? <p className="ap-muted">{paused ? 'Resume autonomy first.' : resume.hint}</p> : null}
        {others.length ? <p>It waits for {others.map((t, i) => <span key={t.taskId}>{i ? ', ' : ''}<button type="button" className="ap-link" onClick={() => onSwitch(t)}>{t.title}</button></span>)}.</p> : null}
        {row.followUps?.length ? <p className="ap-muted">New tasks it wrote: {row.followUps.map((url, i) => <span key={url}>{i ? ', ' : ''}{httpsLink(url) ? <a className="ap-link" href={url} target="_blank" rel="noreferrer">{url.replace(/^https:\/\//, '')}</a> : url}</span>)}</p> : null}
        {problem ? <ErrorNote onDismiss={() => setProblem(undefined)}>{problem}</ErrorNote> : null}
      </section>
      {waitsForBase ? <WaitChoices busy={busy} paused={paused} known={Boolean(row.waitedOn?.length)} onAccept={() => void act(() => api.work.acceptInherited(row.projectId, row.taskId))} onAgain={() => void act(() => api.work.resumeTask(row.projectId, row.taskId))} /> : null}

      {run.error ? <ErrorNote title="Could not read the run" onRetry={() => void run.reload()}>{run.error}</ErrorNote> : null}
      {reading ? <Loading label="Loading the diagram" lines={8} /> : <TaskDiagram key={row.taskId} row={row} drawn={drawn} live={live} />}

      {reading ? null : (
        <Tabs variant="underline" defaultValue="details">
          <TabBar label="More about the task" tabs={[{ id: 'details', label: 'Details' }, { id: 'cost', label: 'Cost' }]} />
          <TabsContent value="details" className="ap-tab"><TaskOverview row={row} run={run.data ?? undefined} report={report} events={events} paused={paused} go={go} onChanged={onChanged} /></TabsContent>
          <TabsContent value="cost" className="ap-tab"><TaskCost run={run.data ?? undefined} /></TabsContent>
        </Tabs>
      )}

      <StopTaskDialog task={stopping ? row : undefined} source={project?.source} onClose={() => setStopping(false)} onStopped={onChanged} />
    </article>
  )
}

/** A task that waits for the base goes on by itself. A person may still choose not to wait, and has to know what each way does. */
function WaitChoices({ busy, paused, known, onAccept, onAgain }: { busy: boolean; paused: boolean; known: boolean; onAccept(): void; onAgain(): void }): ReactNode {
  return (
    <section className="ap-section" aria-label="Do not wait">
      <div className="ap-section__head"><div><h3>Do not wait</h3><p>It goes on by itself once the fix is in. Both of these start the task again from the beginning.</p></div></div>
      <div className="ap-panel">
        <Row label="Try on the base as it is now" hint="For when you have put the check right yourself."><Button loading={busy} disabled={paused} onClick={onAgain}>Start again now</Button></Row>
        {known ? <Row label="Accept that the base fails" hint="Those checks count as failing before this task, and its pull request says so."><Button loading={busy} disabled={paused} onClick={onAccept}>Go on anyway</Button></Row> : null}
      </div>
    </section>
  )
}
