import { useContext, useEffect, useRef, useState } from 'react'
import { EmptyState, SegmentedControl } from 'aifactory-ui'
import { Circle, CircleCheck } from 'lucide-react'
import type { ProjectCard, WorkBoard } from '@autopilot/shared/api'
import type { TaskRow } from '@autopilot/shared/types'
import { api } from '../api'
import { errorText, useLoad, type Loadable } from '../hooks'
import type { Route } from '../lib/route'
import { startSteps } from '../lib/start'
import { countGroups, describeEvaluation, evaluationNotes, groupOf, isWorkFilter, momentOf, shownId, statusOf, WORK_GROUPS, workGroups, type WorkFilter } from '../lib/work'
import { TaskPath } from '../components/TaskPath'
import { Button, ErrorNote, Frame, Loading, Page, PageHead, Section, State } from '../components/ui'
import { TaskPage } from './TaskPage'

const ALL = 'all'
/** The group a person wants to see is kept for the next time, on this computer only. */
const FILTER_KEY = 'autopilot-work-filter'
/** How long the answer to "Look for tasks now" stays. */
const ANSWER_MS = 10_000

function savedFilter(): WorkFilter {
  try {
    const value = window.localStorage.getItem(FILTER_KEY)
    return isWorkFilter(value) ? value : ALL
  } catch {
    return ALL
  }
}

type TaskKey = { projectId: string; taskId: string }
const same = (a: TaskKey, b: TaskKey): boolean => a.projectId === b.projectId && a.taskId === b.taskId

/**
 * Every task of every project, grouped by who has to move next, with the chosen one open next to the list (ADR-0178). In a narrow window
 * one of the two shows at a time.
 */
export function WorkView({ board, task, go }: { board: Loadable<WorkBoard>; task: TaskKey | undefined; go(route: Route): void }) {
  const { wide } = useContext(Frame)
  const [looking, setLooking] = useState(false)
  const [problem, setProblem] = useState<string | undefined>()
  const [project, setProject] = useState(ALL)
  const [filter, setFilter] = useState<WorkFilter>(savedFilter)
  const [answer, setAnswer] = useState<string | undefined>()
  const first = useRef<TaskKey | undefined>(undefined)
  useEffect(() => {
    if (!answer) return
    const timer = setTimeout(() => setAnswer(undefined), ANSWER_MS)
    return () => clearTimeout(timer)
  }, [answer])

  const data = board.data
  if (!data) {
    return (
      <Page head={<PageHead title="Work" />}>
        {board.error ? <ErrorNote title="Could not read the tasks" onRetry={() => void board.reload()}>{board.error}</ErrorNote> : <Loading label="Loading the tasks" />}
      </Page>
    )
  }

  const look = async (): Promise<void> => {
    setLooking(true)
    try {
      setAnswer(undefined)
      const found = await api.work.evaluateNow()
      setAnswer(describeEvaluation(found))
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
  const inProject = chosen === ALL ? data.tasks : data.tasks.filter((t) => t.projectId === chosen)
  const counts = countGroups(inProject)
  const { groups, hidden } = workGroups(inProject, filter === 'done' ? Infinity : undefined)
  const shown = WORK_GROUPS.filter((g) => (filter === ALL || filter === g.id) && groups[g.id].length > 0)
  const listed = shown.flatMap((g) => groups[g.id])
  // With room for both, the task at the top is open until another is chosen. It stays the same one while the list moves under it.
  if (!first.current || !listed.some((t) => same(t, first.current as TaskKey))) first.current = listed[0]
  const open = task ?? (wide ? first.current : undefined)
  const notes = evaluationNotes(data.evaluation, data.projects, data.paused)
  // Another list opens on its own first task.
  const onList = (): void => {
    first.current = undefined
    if (task) go({ view: 'work' })
  }
  const pick = (next: WorkFilter): void => {
    setFilter(next)
    onList()
    try {
      window.localStorage.setItem(FILTER_KEY, next)
    } catch {
      // Not kept for next time; the list still changes.
    }
  }
  const head = (
    <PageHead title="Work" actions={running ? <Button loading={looking} disabled={data.paused} onClick={() => void look()}>Look for tasks now</Button> : undefined}>
      {data.projects.length > 1 && data.tasks.length > 0 ? (
        <SegmentedControl aria-label="Project" size="sm" value={chosen} onValueChange={(id) => { setProject(id); onList() }} options={[{ value: ALL, label: 'All projects' }, ...data.projects.map((p) => ({ value: p.id, label: p.name }))]} />
      ) : null}
    </PageHead>
  )
  const problems = (
    <>
      {problem ? <ErrorNote onDismiss={() => setProblem(undefined)}>{problem}</ErrorNote> : null}
      {board.error ? <ErrorNote title="This list may be out of date" onRetry={() => void board.reload()}>{board.error}</ErrorNote> : null}
    </>
  )
  const list = (
    <>
      {problems}
      {!running ? <GetStarted projects={data.projects} go={go} /> : null}
      {inProject.length > 0 ? (
        <div className="ap-filter" role="group" aria-label="Show">
          {[{ id: ALL, label: 'All' } as const, ...WORK_GROUPS].map((g) => (
            <button key={g.id} type="button" data-group={g.id} aria-pressed={filter === g.id} onClick={() => pick(g.id)}>
              {g.label}{g.id === ALL ? null : <span className="ap-count">{counts[g.id]}</span>}
            </button>
          ))}
        </div>
      ) : null}
      <div role="status" className="ap-answer">{answer}</div>
      {running && notes.length > 0 ? <ul className="ap-notes" aria-label="About looking for tasks">{notes.map((n) => <li key={n}>{n}</li>)}</ul> : null}
      {inProject.length > 0 && shown.length === 0 ? <p className="ap-none">No task here now. <button type="button" className="ap-link" onClick={() => pick(ALL)}>Show all</button></p> : null}
      {shown.map((g) => (
        <section className="ap-group" key={g.id} data-group={g.id} aria-labelledby={`group-${g.id}`}>
          {/* With one group on screen the pressed filter is its title. */}
          <h2 id={`group-${g.id}`} className={filter === ALL ? undefined : 'sr-only'}>{g.label}</h2>
          <ul>
            {groups[g.id].map((row) => (
              <TaskLine
                key={`${row.projectId}/${row.taskId}`}
                row={row}
                project={chosen === ALL && data.projects.length > 1 ? data.projects.find((p) => p.id === row.projectId)?.name : undefined}
                current={open ? same(row, open) : false}
                whole={!wide}
                onOpen={() => go({ view: 'work', task: { projectId: row.projectId, taskId: row.taskId } })}
              />
            ))}
          </ul>
          {g.id === 'done' && hidden > 0 ? (
            <p className="ap-group__foot"><button type="button" className="ap-link" onClick={() => pick('done')}>Show all {counts.done}</button></p>
          ) : null}
        </section>
      ))}
    </>
  )

  if (!open && listed.length === 0 && !running) {
    return (
      <Page head={head} split>
        <div className="ap-list ap-list--start">{list}</div>
        {wide ? (
          <aside className="ap-detail ap-detail--quiet" aria-label="How a task runs">
            <h2>What happens to each task</h2>
            <TaskPath />
          </aside>
        ) : null}
      </Page>
    )
  }
  return (
    <Page head={head} split>
      {wide || !task ? <div className="ap-list">{list}{running && inProject.length === 0 ? <EmptyState className="ap-empty" variant="bare" title="No tasks yet" description="Ready tasks assigned to you appear here when they are taken." /> : null}</div> : null}
      {open ? (
        <TaskPage
          key={`${open.projectId}/${open.taskId}`}
          row={data.tasks.find((t) => same(t, open))}
          wanted={open}
          tasks={data.tasks}
          project={data.projects.find((p) => p.id === open.projectId)}
          paused={data.paused}
          go={go}
          onChanged={() => void board.reload()}
        />
      ) : wide ? <div className="ap-detail" /> : null}
    </Page>
  )
}

/** One task of the list. Its reason is cut to one line only while the whole of it is a press away in the pane next to it. */
function TaskLine({ row, project, current, whole, onOpen }: { row: TaskRow; project: string | undefined; current: boolean; whole: boolean; onOpen(): void }) {
  const status = statusOf(row)
  const moment = momentOf(row)
  return (
    <li>
      <button type="button" className="ap-taskrow" aria-current={current || undefined} data-group={groupOf(row)} onClick={onOpen}>
        <span className="ap-taskrow__title">{row.title}</span>
        <span className="ap-taskrow__moment">{moment}</span>
        <span className="ap-taskrow__meta">
          <State tone={status.tone}>{status.label}</State>
          {[shownId(row.taskId), project].filter(Boolean).map((part) => <span key={part}>{part}</span>)}
        </span>
        {row.reason && groupOf(row) === 'needs-you' ? <span className="ap-taskrow__reason" data-whole={whole || undefined}>{row.reason}</span> : null}
      </button>
    </li>
  )
}

/** What is missing before the first task runs by itself, each line with its button. Everything here is read from what is stored: nothing is tested or sent. */
function GetStarted({ projects, go }: { projects: readonly ProjectCard[]; go(route: Route): void }) {
  const facts = useLoad(async () => {
    const [checks, statuses, settings] = await Promise.all([api.app.doctor(), api.integrations.status(), api.settings.get()])
    return { checks, statuses, settings }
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
