import { useState } from 'react'
import { Badge, Button, EmptyState } from '@nevespvasco/dark-ui-kit'
import type { WorkBoard } from '@autopilot/shared/api'
import type { TaskRow } from '@autopilot/shared/types'
import { api } from '../api'
import { errorText, type Loadable } from '../hooks'
import { describeEvaluation, PHASE_LABEL, PHASE_TONE, sizeLabel, taskActions, tasksByProject } from '../lib/work'
import { TaskDetail } from './TaskDetail'

const KIT_TONE = { neutral: 'neutral', accent: 'neutral', success: 'success', warning: 'warning', error: 'danger', info: 'info' } as const

export function WorkView({ board }: { board: Loadable<WorkBoard> }) {
  const [selected, setSelected] = useState<{ projectId: string; taskId: string } | undefined>()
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
  const chosen = selected ? data.tasks.find((t) => t.projectId === selected.projectId && t.taskId === selected.taskId) : undefined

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
        groups.map((group) => (
          <section key={group.id} className="ap-card" aria-label={group.name}>
            <h2>{group.name}</h2>
            {group.tasks.length === 0 ? (
              <p className="ap-muted">{data.projects.find((p) => p.id === group.id)?.enabled ? 'Nothing taken yet. Ready tasks assigned to you appear here.' : 'Switched off. Turn it on in Projects.'}</p>
            ) : (
              <table className="ap-table">
                <thead>
                  <tr><th>Task</th><th>State</th><th>Size</th><th>Pull request</th><th>What now</th><th><span className="sr-only">Actions</span></th></tr>
                </thead>
                <tbody>
                  {group.tasks.map((row) => (
                    <TaskLine key={row.taskId} row={row} selected={chosen?.taskId === row.taskId && chosen.projectId === row.projectId} busy={busy} onSelect={() => setSelected({ projectId: row.projectId, taskId: row.taskId })} onStop={() => void act(() => api.work.stopTask(row.projectId, row.taskId))} onResume={() => void act(() => api.work.resumeTask(row.projectId, row.taskId))} />
                  ))}
                </tbody>
              </table>
            )}
          </section>
        ))
      )}
      {chosen ? <TaskDetail row={chosen} /> : null}
    </>
  )
}

function TaskLine(props: { row: TaskRow; selected: boolean; busy: boolean; onSelect(): void; onStop(): void; onResume(): void }) {
  const { row } = props
  const can = taskActions(row)
  return (
    <tr data-selected={props.selected} onClick={props.onSelect}>
      <td>
        <button type="button" className="ap-link" onClick={props.onSelect} aria-label={`Open ${row.taskId}`} style={{ all: 'unset', cursor: 'pointer' }}>
          <strong>{row.taskId}</strong> <span className="ap-muted">{row.title}</span>
        </button>
      </td>
      <td><Badge variant={KIT_TONE[PHASE_TONE[row.phase]]}>{PHASE_LABEL[row.phase]}</Badge></td>
      <td>{sizeLabel(row.size)}</td>
      <td>{row.pullRequestUrl ? <a href={row.pullRequestUrl} target="_blank" rel="noreferrer">#{row.pullRequest?.number ?? 'PR'}</a> : <span className="ap-faint">–</span>}</td>
      <td className="ap-muted">{row.reason ?? ''}</td>
      <td onClick={(e) => e.stopPropagation()}>
        <div className="ap-actions">
          {can.stop ? <Button size="sm" variant="secondary" disabled={props.busy} onClick={props.onStop}>Stop</Button> : null}
          {can.resume ? <Button size="sm" variant="primary" disabled={props.busy} onClick={props.onResume}>Resume</Button> : null}
        </div>
      </td>
    </tr>
  )
}
