import { useEffect, useState } from 'react'
import { Button, IconButton } from '@nevespvasco/dark-ui-kit'
import { ExternalLink, Play, Square } from 'lucide-react'
import type { TaskAppView } from '@autopilot/shared/api'
import type { TaskRow } from '@autopilot/shared/types'
import { api } from '../api'
import { errorText, useLoad } from '../hooks'

/** The last lines of what the server printed, enough to see why it did not come up. */
const lastLines = (text: string | undefined, n = 6): string => (text ? text.trimEnd().split('\n').slice(-n).join('\n') : '')

/** What to tell the person when the app cannot run or stopped on its own. Empty when there is nothing to say. */
export function taskAppProblem(view: TaskAppView | undefined): string {
  if (!view || view.state !== 'failed') return ''
  const tail = lastLines(view.output)
  return [`The app did not start: ${view.detail ?? 'it stopped.'}`, tail].filter(Boolean).join('\n')
}

/**
 * Runs what the task has done so far (ADR-0134): the project's dev server, started in the task's worktree, on a press. While it is
 * starting or up, it is asked about every few seconds, so a server that stops on its own is shown as stopped.
 */
export function TaskAppControl({ row, onProblem }: { row: TaskRow; onProblem(text: string | undefined): void }) {
  const status = useLoad<TaskAppView>(() => api.taskApp.status(row.projectId, row.taskId), [row.projectId, row.taskId, row.runId, row.phase])
  const [busy, setBusy] = useState<'start' | 'stop' | 'open' | undefined>()
  const view = status.data
  const { reload } = status
  const up = view?.state === 'starting' || view?.state === 'ready'
  useEffect(() => {
    if (!up) return
    const timer = setInterval(() => void reload(), 3000)
    return () => clearInterval(timer)
  }, [up, reload])
  useEffect(() => {
    const text = taskAppProblem(view)
    if (text) onProblem(text)
  }, [view, onProblem])

  const act = async (kind: 'start' | 'stop' | 'open', what: () => Promise<unknown>): Promise<void> => {
    setBusy(kind)
    onProblem(undefined)
    try {
      await what()
    } catch (error) {
      onProblem(errorText(error))
    } finally {
      setBusy(undefined)
      await reload()
    }
  }

  if (!view) return null
  const start = (): void => {
    if (view.state === 'unavailable') return onProblem(view.detail ?? 'The app cannot run for this task.')
    void act('start', () => api.taskApp.start(row.projectId, row.taskId))
  }
  const hint = view.state === 'unavailable' ? view.detail : view.detail ?? `Starts ${view.command ?? 'the app'} in this task's worktree, with what it has done so far.`

  if (view.state === 'ready')
    return (
      <div className="ap-row ap-task__app" role="group" aria-label="The app of this task">
        <IconButton aria-label="Stop the app" title="Stop the app" size="sm" variant="ghost" disabled={busy !== undefined} onClick={() => void act('stop', () => api.taskApp.stop(row.projectId, row.taskId))}>
          <Square />
        </IconButton>
        <Button size="sm" variant="secondary" leadingIcon={<ExternalLink />} loading={busy === 'open'} title={view.url} onClick={() => void act('open', () => api.taskApp.open(row.projectId, row.taskId))}>
          Open the app
        </Button>
      </div>
    )
  return (
    <Button
      size="sm"
      variant="ghost"
      leadingIcon={<Play />}
      loading={busy === 'start' || view.state === 'starting'}
      loadingLabel="Starting the app"
      title={hint}
      aria-description={hint}
      onClick={start}
    >
      {view.state === 'starting' || busy === 'start' ? 'Starting the app…' : view.state === 'failed' ? 'Run the app again' : 'Run the app'}
    </Button>
  )
}
