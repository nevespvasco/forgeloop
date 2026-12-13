import { useState } from 'react'
import { AgentInbox, Badge, Button, EmptyState } from '@nevespvasco/dark-ui-kit'
import type { WorkBoard } from '@autopilot/shared/api'
import { api } from '../api'
import { errorText, useLoad, type Loadable } from '../hooks'
import { describeEvaluation, describeFailurePattern, inboxOf, INBOX_COLUMNS, tasksByProject } from '../lib/work'
import type { OpenTask } from '../App'

/** The tasks of every project; a task opens on its own full page. */
export function WorkView({ board, onOpen }: { board: Loadable<WorkBoard>; onOpen(task: OpenTask): void }) {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | undefined>()
  // The same failure in several runs, read again when the board changes (ADR-0124). A ledger that cannot be read hides this card, nothing else.
  const failures = useLoad(() => api.failures.patterns(), [board.data?.tasks])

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
      {failures.data && failures.data.length > 0 ? (
        <section className="ap-card" aria-label="Failures that repeat">
          <h2>The same failure keeps coming back</h2>
          <ul className="ap-list">
            {failures.data.slice(0, 5).map((pattern) => {
              const { title, detail } = describeFailurePattern(pattern)
              return (
                <li key={pattern.signature}>
                  <Badge variant="warning">{pattern.runs.length}×</Badge> <strong>{title}</strong> <span className="ap-muted">{detail}</span>
                </li>
              )
            })}
          </ul>
        </section>
      ) : null}
      {data.evaluation?.notes.length ? (
        <ul className="ap-list ap-faint">
          {data.evaluation.notes.map((n) => <li key={n}>{n}</li>)}
        </ul>
      ) : null}

      {data.projects.length === 0 ? (
        <EmptyState title="No projects yet" description="Add a project in Projects, set where its tasks come from, and switch it on." />
      ) : (
        groups.map((group) => {
          const { items, hidden, queued } = inboxOf(group.tasks)
          const open = (taskId: string): void => onOpen({ projectId: group.id, taskId })
          return (
            <section key={group.id} className="ap-project" aria-label={group.name}>
              {group.tasks.length === 0 ? (
                <div className="ap-card">
                  <h2>{group.name}</h2>
                  <p className="ap-muted">{data.projects.find((p) => p.id === group.id)?.enabled ? 'Nothing taken yet. Ready tasks assigned to you appear here.' : 'Switched off. Turn it on in Projects.'}</p>
                </div>
              ) : (
                <>
                  <AgentInbox
                    className="ap-inbox"
                    section="Work"
                    title={group.name}
                    items={items}
                    onItemsChange={() => undefined}
                    columns={INBOX_COLUMNS}
                    live
                    disabled={busy}
                    openLabel="Open task"
                    expandedId={null}
                    onItemToggle={(item) => open(item.id)}
                    onApprove={(item) => void act(() => api.work.resumeTask(group.id, item.id))}
                    onReject={(item) => open(item.id)}
                    onOpen={(item) => open(item.id)}
                  />
                  {hidden > 0 ? <p className="ap-faint ap-inbox__more">{hidden} older finished {hidden === 1 ? 'task is' : 'tasks are'} not shown. They stay in Usage.</p> : null}
                  {queued.length > 0 ? (
                    <ul className="ap-list ap-inbox__queued" aria-label={`${group.name}: queued tasks`}>
                      {queued.map((row) => (
                        <li key={row.taskId}>
                          <Badge variant="neutral">Queued</Badge>
                          <button type="button" className="ap-need__task" onClick={() => open(row.taskId)} aria-label={`Open ${row.taskId}`}>
                            <strong>{row.taskId}</strong> <span className="ap-muted">{row.title}{row.reason ? `: ${row.reason}` : ''}</span>
                          </button>
                        </li>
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
