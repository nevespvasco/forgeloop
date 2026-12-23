import { useEffect, useState } from 'react'
import type { TaskAppView } from '@autopilot/shared/api'
import type { TaskRow } from '@autopilot/shared/types'
import { api } from '../api'
import { Button, ErrorNote, Row } from '../components/ui'
import { errorText, useLoad } from '../hooks'
import type { Route } from '../lib/route'

/** The last lines of what the server printed, enough to see why it did not come up. */
const lastLines = (text: string | undefined, n = 6): string => (text ? text.trimEnd().split('\n').slice(-n).join('\n') : '')

/**
 * Runs what the task has done so far (ADR-0134): the project's dev server, started in the task's worktree, on a press. While it is
 * starting or up, it is asked about every few seconds, so a server that stops on its own is shown as stopped.
 */
export function TaskAppControl({ row, go }: { row: TaskRow; go(route: Route): void }) {
  const status = useLoad<TaskAppView>(() => api.taskApp.status(row.projectId, row.taskId), [row.projectId, row.taskId, row.runId, row.phase])
  const [busy, setBusy] = useState<'start' | 'stop' | 'open' | undefined>()
  const [problem, setProblem] = useState<string | undefined>()
  const view = status.data
  const { reload } = status
  const up = view?.state === 'starting' || view?.state === 'ready'
  useEffect(() => {
    if (!up) return
    const timer = setInterval(() => void reload(), 3000)
    return () => clearInterval(timer)
  }, [up, reload])

  const act = async (kind: 'start' | 'stop' | 'open', what: () => Promise<unknown>): Promise<void> => {
    setBusy(kind)
    setProblem(undefined)
    try {
      await what()
    } catch (error) {
      setProblem(errorText(error))
    } finally {
      setBusy(undefined)
      await reload()
    }
  }
  if (!view) return null

  const start = (): void => void act('start', () => api.taskApp.start(row.projectId, row.taskId))
  const stop = (): void => void act('stop', () => api.taskApp.stop(row.projectId, row.taskId))
  const off = view.state === 'unavailable'
  // Without a command there is a place to go; without a worktree there is only the reason.
  const unset = off && !view.command
  const hint = off ? view.detail : view.state === 'ready' ? `Running at ${view.url ?? 'its address'}.` : (view.detail && view.state !== 'failed' ? view.detail : `Starts ${view.command ?? 'the app'} in this task's own copy of the project.`)
  return (
    <div className="ap-panel">
      <Row label="See what it has done so far" hint={hint}>
        {up ? <Button loading={busy === 'stop'} onClick={stop}>Stop the app</Button> : null}
        {view.state === 'ready' ? <Button loading={busy === 'open'} onClick={() => void act('open', () => api.taskApp.open(row.projectId, row.taskId))}>Open the app</Button> : null}
        {unset ? <Button onClick={() => go({ view: 'projects', projectId: row.projectId, tab: 'environment' })}>Set the command</Button> : null}
        {!up && !unset ? <Button loading={busy === 'start'} disabled={off} onClick={start}>{view.state === 'failed' ? 'Run the app again' : 'Run the app'}</Button> : null}
        {view.state === 'starting' ? <span role="status" className="ap-muted">Starting…</span> : null}
      </Row>
      {problem || view.state === 'failed' ? (
        <div className="ap-panel__body">
          <ErrorNote title={problem ? undefined : `The app did not start: ${view.detail ?? 'it stopped.'}`}>{problem ?? (lastLines(view.output) ? <pre className="ap-output">{lastLines(view.output)}</pre> : 'It printed nothing.')}</ErrorNote>
        </div>
      ) : null}
    </div>
  )
}
