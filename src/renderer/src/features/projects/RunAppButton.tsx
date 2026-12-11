import { useEffect, useState } from 'react'
import type { AppRunConfig, AppRunStatus, Project } from '@shared/domain'
import { appPlatformsOf, appRunIssues } from '@shared/domain-helpers'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { CodeBlock } from '@/components/CodeBlock'
import { ErrorState } from '@/components/EmptyState'
import { Menu } from '@/components/Menu'
import { Modal } from '@/components/Modal'
import { SkeletonBlock } from '@/components/Skeleton'
import { StatusLabel } from '@/components/StatusLabel'
import { Tooltip } from '@/components/Tooltip'
import { RunAppEditor } from '@/features/factories/steps/DeviceStepBody'
import { errorMessage } from '@/lib/errors'
import { isLive, openProjectApp, runProjectApp, saveRunApp, stopProjectApp, useProjectApp } from '@/state/appRun'
import { toast } from '@/state/toasts'

const LABEL = { web: 'Web', android: 'Android', ios: 'iOS' } as const

/** One line for the button's tooltip: what the saved settings would start. */
function describeConfig(config: AppRunConfig | undefined): string {
  if (!config) return 'Choose where to run this project’s app'
  return `Runs on ${appPlatformsOf(config).map((p) => LABEL[p]).join(', ')}${config.web ? ` (${config.web.command.trim()})` : ''}`
}

/**
 * Runs the project's app at any time, without a step (ADR-0065). The first press asks where (web, Android, iOS) and
 * remembers it in the project; after that it starts at once. While it runs the button shows Open and Stop.
 */
export function RunAppButton({ project }: { project: Project }) {
  const statuses = useProjectApp(project.id)
  const [setup, setSetup] = useState(false)
  const [logs, setLogs] = useState(false)
  const [starting, setStarting] = useState(false)
  const [stopping, setStopping] = useState(false)
  const live = statuses.filter(isLive)
  const web = statuses.find((status) => status.platform === 'web' && status.state === 'ready')
  const failed = statuses.filter((status) => status.state === 'failed')
  const busy = starting || live.some((status) => status.state === 'starting')

  // `target` is the project as just saved by the dialog: this component's own `project` is the one from before the save.
  const start = async (target: Project = project): Promise<void> => {
    if (!target.runApp) return setSetup(true)
    setStarting(true)
    try {
      await runProjectApp(target)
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

  return (
    <>
      {live.length > 0 ? (
        <>
          {web ? (
            <Tooltip label={web.url ?? 'Open the app'}>
              <Button size="sm" icon="external" onClick={() => void openProjectApp(project.id)}>Open</Button>
            </Tooltip>
          ) : null}
          <Tooltip label={busy ? 'The app is still starting' : 'Stop the app'}>
            <Button size="sm" icon="stop" loading={stopping} onClick={() => void stop()}>{stopping ? 'Stopping…' : busy ? 'Starting… Stop' : 'Stop app'}</Button>
          </Tooltip>
        </>
      ) : (
        <Tooltip label={describeConfig(project.runApp)}>
          <Button size="sm" icon="play" loading={busy} disabled={Boolean(project.archivedAt)} onClick={() => void start()}>Run app</Button>
        </Tooltip>
      )}
      <Menu
        iconOnly
        size="sm"
        align="end"
        label="Run app options"
        items={[
          { id: 'setup', label: 'Run app settings…', icon: 'sliders', onSelect: () => setSetup(true) },
          { id: 'logs', label: 'Show what the app printed…', icon: 'terminal', onSelect: () => setLogs(true), disabled: statuses.length === 0 }
        ]}
      />
      {failed.length > 0 && live.length === 0 ? (
        <Tooltip label={failed.map((s) => `${LABEL[s.platform]}: ${s.detail ?? 'failed'}`).join(' · ')}>
          <span role="status">
            <StatusLabel tone="error" icon="alert">{failed.map((s) => LABEL[s.platform]).join(' and ')} did not start</StatusLabel>
          </span>
        </Tooltip>
      ) : null}
      {setup ? <RunAppDialog project={project} onClose={() => setSetup(false)} onRun={(saved) => void start(saved)} /> : null}
      {logs ? <AppLogDialog project={project} statuses={statuses} onClose={() => setLogs(false)} /> : null}
    </>
  )
}

/** Where the project's app runs. Starts from what is saved, or from a suggestion read from the project's files. */
function RunAppDialog({ project, onClose, onRun }: { project: Project; onClose(): void; onRun(saved: Project): void }) {
  const [draft, setDraft] = useState<AppRunConfig | undefined>(project.runApp)
  const [saving, setSaving] = useState<'save' | 'run'>()
  useEffect(() => {
    if (project.runApp) return
    let live = true
    api.appRun
      .suggest(project.id)
      .then((suggested) => live && setDraft(Object.keys(suggested).length > 0 ? suggested : { web: { command: '', url: 'http://localhost:3000', readyTimeoutSec: 60, keep: 'until-stopped', open: true, screenshot: false } }))
      .catch(() => live && setDraft({}))
    return () => {
      live = false
    }
  }, [project.id, project.runApp])

  const issues = draft ? appRunIssues(draft) : {}
  const first = Object.values(issues)[0]
  const none = draft !== undefined && appPlatformsOf(draft).length === 0

  const save = async (run: boolean): Promise<void> => {
    if (!draft) return
    setSaving(run ? 'run' : 'save')
    try {
      const saved = await saveRunApp(project, none ? undefined : draft)
      onClose()
      if (run && !none) onRun(saved)
    } catch (error) {
      toast.error('Could not save Run app settings', errorMessage(error))
    } finally {
      setSaving(undefined)
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="Run app"
      description={`Where to run ${project.name}’s app. This is saved in the project, on this computer, and used by the Run app button. Pressing it starts what you set here.`}
      size="lg"
      footer={
        <>
          {none ? <Button variant="danger" disabled={!draft} loading={saving === 'save'} onClick={() => void save(false)}>Clear</Button> : null}
          <span className="spacer" />
          <Button onClick={onClose}>Cancel</Button>
          {none ? null : <Button disabled={!draft || Boolean(first)} loading={saving === 'save'} onClick={() => void save(false)}>Save</Button>}
          <Button variant="primary" icon="play" disabled={!draft || none || Boolean(first)} loading={saving === 'run'} onClick={() => void save(true)}>Save and run</Button>
        </>
      }
    >
      {draft ? <RunAppEditor app={draft} projectPath={project.path} tests={false} onChange={setDraft} /> : <SkeletonBlock rows={4} label="Looking at the project" />}
      {draft && first && !none ? <div role="status"><StatusLabel tone="warning" icon="alert">{first}</StatusLabel></div> : null}
    </Modal>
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
      {problem ? (
        <ErrorState compact title="Could not read the app’s output" message={problem} onRetry={load} />
      ) : text === undefined ? (
        <SkeletonBlock rows={5} label="Loading the app’s output" />
      ) : (
        <CodeBlock label="App log" maxHeight="lg" copy empty="Nothing printed yet.">{text}</CodeBlock>
      )}
    </Modal>
  )
}
