import { useState } from 'react'
import { Badge, Button, EmptyState, TaskBoard } from '@nevespvasco/dark-ui-kit'
import type { WorkBoard } from '@autopilot/shared/api'
import type { TaskRow } from '@autopilot/shared/types'
import { api } from '../api'
import { errorText, type Loadable } from '../hooks'
import { describeEvaluation, kanbanOf, KANBAN_COLUMNS, KANBAN_LABELS, needsYou, PHASE_LABEL, PHASE_TONE, taskActions, tasksByProject } from '../lib/work'
import type { OpenTask } from '../App'

const KIT_TONE = { neutral: 'neutral', accent: 'neutral', success: 'success', warning: 'warning', error: 'danger', info: 'info' } as const

/** The tasks of every project; a task opens on its own full page. */
export function WorkView({ board, onOpen }: { board: Loadable<WorkBoard>; onOpen(task: OpenTask): void }) {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | undefined>()

  const act = async (run: () => Promise<unknown>): Promise<void> => {
    setBusy(true)
    try {
      await run()
      setProblem(undefined)
      await board.reload()
    } catch (error) {
      setProblem(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  if (board.loading) return <p className="ap-muted" role="status">Loading…</p>
  if (board.error || !board.data)
    return (
      <div role="alert" className="ap-card">
        <p>Could not read the board: {board.error ?? 'no answer'}</p>
        <Button size="sm" onClick={() => void board.reload()}>Try again</Button>
      </div>
    )

  const data = board.data
  const groups = tasksByProject(data)

  return (
    <>
      <header className="ap-head">
        <div>
          <h1>Work</h1>
          <p className="ap-muted" aria-live="polite">{data.paused ? 'Autonomy is paused: nothing new starts.' : describeEvaluation(data.evaluation)}</p>
        </div>
        <div className="ap-actions">
          <Button size="sm" loading={busy} disabled={data.paused} onClick={() => void act(() => api.work.evaluateNow())}>Look for tasks now</Button>
        </div>
      </header>
      {problem ? <p role="alert" className="ap-card">{problem}</p> : null}
      {data.evaluation?.notes.length ? (
        <ul className="ap-list ap-faint">
          {data.evaluation.notes.map((n) => <li key={n}>{n}</li>)}
        </ul>
      ) : null}

      {data.projects.length === 0 ? (
        <EmptyState title="No projects yet" description="Add a project in Projects, set where its tasks come from, and switch it on." />
      ) : (
        groups.map((group) => {
          const { cards, hidden } = kanbanOf(group.tasks)
          const waiting = needsYou(group.tasks)
          return (
            <section key={group.id} className="ap-project" aria-label={group.name}>
              {group.tasks.length === 0 ? (
                <div className="ap-card">
                  <h2>{group.name}</h2>
                  <p className="ap-muted">{data.projects.find((p) => p.id === group.id)?.enabled ? 'Nothing taken yet. Ready tasks assigned to you appear here.' : 'Switched off. Turn it on in Projects.'}</p>
                </div>
              ) : (
                <>
                  <TaskBoard
                    className="ap-kanban"
                    breadcrumb={['Work', group.name]}
                    columns={KANBAN_COLUMNS}
                    tasks={cards}
                    labels={KANBAN_LABELS}
                    searchPlaceholder="Find a task"
                    filterLabel="Filter"
                    onTaskOpen={(card) => onOpen({ projectId: group.id, taskId: card.id })}
                  />
                  {hidden > 0 ? <p className="ap-faint ap-kanban__more">{hidden} older finished {hidden === 1 ? 'task is' : 'tasks are'} not shown. They stay in Usage.</p> : null}
                  {waiting.length > 0 ? (
                    <ul className="ap-list ap-kanban__waiting" aria-label={`${group.name}: tasks that need you`}>
                      {waiting.map((row) => (
                        <TaskNeed key={row.taskId} row={row} busy={busy} onSelect={() => onOpen({ projectId: row.projectId, taskId: row.taskId })} onResume={() => void act(() => api.work.resumeTask(row.projectId, row.taskId))} />
                      ))}
                    </ul>
                  ) : null}
                </>
              )}
            </section>
          )
        })
      )}
    </>
  )
}

/** A task that waits for a person: why, and the one press that moves it on. */
function TaskNeed(props: { row: TaskRow; busy: boolean; onSelect(): void; onResume(): void }) {
  const { row } = props
  const can = taskActions(row)
  return (
    <li className="ap-need">
      <Badge variant={KIT_TONE[PHASE_TONE[row.phase]]}>{PHASE_LABEL[row.phase]}</Badge>
      <button type="button" className="ap-need__task" onClick={props.onSelect} aria-label={`Open ${row.taskId}`}>
        <strong>{row.taskId}</strong> <span className="ap-muted">{row.reason ?? row.title}</span>
      </button>
      {can.resume ? <Button size="sm" variant="primary" disabled={props.busy} onClick={props.onResume}>Resume</Button> : null}
    </li>
  )
}
