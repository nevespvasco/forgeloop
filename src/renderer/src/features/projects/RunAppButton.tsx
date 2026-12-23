import { useEffect, useState, type ReactNode } from 'react'
import type { AppRunConfig, AppRunStatus, Project } from '@shared/domain'
import { appPlatformsOf } from '@shared/domain-helpers'
import { api } from '@/api'
import { Button } from '@/components/Button'
import type { MenuItem } from '@/components/Menu'
import { Modal } from '@/components/Modal'
import { Icon } from '@/components/Icon'
import { openRunAppSettings } from './projectDraft'
import { errorMessage } from '@/lib/errors'
import { isLive, openProjectApp, runProjectApp, stopProjectApp, useProjectApp } from '@/state/appRun'

const LABEL = { web: 'Web', android: 'Android', ios: 'iOS' } as const

/** One line for the button's tooltip: what the saved settings would start. */
function describeConfig(config: AppRunConfig | undefined): string {
  if (!config) return ''
  return `Runs on ${appPlatformsOf(config).map((p) => LABEL[p]).join(', ')}${config.web ? ` (${config.web.command.trim()})` : ''}`
}

/** What the app is doing and the choices over it, shared by the button and the menu entries of a title bar. */
export function useRunApp(project: Project) {
  const statuses = useProjectApp(project.id)
  const [logs, setLogs] = useState(false)
  const [starting, setStarting] = useState(false)
  const [stopping, setStopping] = useState(false)
  const live = statuses.filter(isLive)
  const web = statuses.find((status) => status.platform === 'web' && status.state === 'ready')
  const failed = statuses.filter((status) => status.state === 'failed')
  const busy = starting || live.some((status) => status.state === 'starting')

  const start = async (): Promise<void> => {
    setStarting(true)
    try {
      await runProjectApp(project)
    } finally {
      setStarting(false)
    }
  }

  // Stop stays pressable while the app is starting: that is exactly when someone may want to give up on it.
  const stop = async (): Promise<void> => {
    setStopping(true)
    try {
      await stopProjectApp(project.id)
    } finally {
      setStopping(false)
    }
  }

  /** The two choices over the app, for the title bar's one menu (ADR-0092). */
  const items: MenuItem[] = [
    { id: 'run-app-setup', label: project.runApp ? 'Run app settings' : 'Set up Run app', icon: 'sliders', onSelect: () => openRunAppSettings(project.id) },
    ...(project.runApp || statuses.length > 0 ? [{ id: 'run-app-logs', label: 'Show what the app printed…', icon: 'terminal' as const, onSelect: () => setLogs(true), disabled: statuses.length === 0 }] : [])
  ]
  const dialogs = logs ? <AppLogDialog project={project} statuses={statuses} onClose={() => setLogs(false)} /> : null
  return { project, live, web, failed, busy, stopping, start, stop, items, dialogs }
}

export type RunApp = ReturnType<typeof useRunApp>

/** Gives a title bar the app's state without it having to call the hook before an early return. */
export function WithRunApp({ project, children }: { project: Project; children(app: RunApp): ReactNode }) {
  return <>{children(useRunApp(project))}</>
}

/**
 * Runs the project's app at any time, without a step (ADR-0065). Shown once the project's Settings say how (or while something still
 * runs); while it runs the button shows Open and Stop. Its settings and log are entries of the title bar's one menu.
 */
export function RunAppButton({ app }: { app: RunApp }) {
  const { project, live, web, failed, busy, stopping } = app
  if (!project.runApp && live.length === 0) return null
  return (
    <>
      {live.length > 0 ? (
        <>
          {web ? <Button size="sm" icon="external" onClick={() => void openProjectApp(project.id)} title={web.url}>Open</Button> : null}
          <Button size="sm" icon="stop" loading={stopping} onClick={() => void app.stop()} title={busy ? 'The app is still starting' : undefined}>{stopping ? 'Stopping…' : busy ? 'Starting… Stop' : 'Stop app'}</Button>
        </>
      ) : (
        <Button size="sm" icon="play" loading={busy} disabled={Boolean(project.archivedAt)} title={describeConfig(project.runApp)} onClick={() => void app.start()}>Run app</Button>
      )}
      {failed.length > 0 && live.length === 0 ? (
        <span className="field__hint" role="status" title={failed.map((s) => `${LABEL[s.platform]}: ${s.detail ?? 'failed'}`).join('\n')}>
          <Icon name="alert" size={14} /> {failed.map((s) => LABEL[s.platform]).join(' and ')} did not start
        </span>
      ) : null}
    </>
  )
}

/** The tail of what the running (or last run) app printed. Read when opened and on Refresh; never in the background. */
function AppLogDialog({ project, statuses, onClose }: { project: Project; statuses: AppRunStatus[]; onClose(): void }) {
  const [text, setText] = useState<string>()
  const [problem, setProblem] = useState<string>()
  const load = (): void => {
    api.appRun
      .output(project.id)
      .then((out) => {
        setText(out)
        setProblem(undefined)
      })
      .catch((error) => setProblem(errorMessage(error)))
  }
  useEffect(load, [project.id])
  return (
    <Modal open onClose={onClose} title="What the app printed" description={statuses.map((s) => `${LABEL[s.platform]}: ${s.state}${s.detail ? ` (${s.detail})` : ''}`).join(' · ')} size="lg" footer={<><Button variant="ghost" icon="refresh" onClick={load}>Refresh</Button><Button onClick={onClose}>Close</Button></>}>
      {problem ? <p className="field__hint" role="alert">{problem}</p> : <pre className="terminal" tabIndex={0} aria-label="App log">{text === undefined ? 'Loading…' : text.trim() === '' ? 'Nothing printed yet.' : text}</pre>}
    </Modal>
  )
}
