import { useEffect, useState } from 'react'
import type { AppPlatform, DeviceActionName, StepRun, WebActionName } from '@shared/domain'
import { api } from '@/api'
import { ErrorState } from '@/components/EmptyState'
import { Skeleton } from '@/components/Skeleton'
import { errorMessage } from '@/lib/errors'
import { Icon } from '@/components/Icon'
import { TerminalOutput } from './StepOutput'

const PLATFORM_LABEL: Record<AppPlatform, string> = { web: 'Web', android: 'Android', ios: 'iOS' }

const ACTION_LABEL: Record<DeviceActionName | WebActionName, string> = {
  'start-server': 'Start the dev server',
  'wait-ready': 'Wait for it to answer',
  'open-browser': 'Open it in the browser',
  uninstall: 'Uninstall the app',
  install: 'Install the app',
  'clear-data': 'Clear the app’s data',
  launch: 'Launch the app',
  'open-url': 'Open the link',
  test: 'Run the UI tests',
  screenshot: 'Take a screenshot'
}

/** How the device came to be ready, in one phrase. */
function readiness(device: NonNullable<StepRun['device']>): string {
  if (device.reused) return 'already prepared by an earlier step'
  if (device.bootedByForgeloop) return `started in ${(device.bootMs / 1000).toFixed(1)}s`
  return 'was already running'
}

/** One screenshot a device step saved, read from the run's folder. */
function Screenshot({ runId, name }: { runId: string; name: string }) {
  const [src, setSrc] = useState<string | null | undefined>(undefined)
  // null from the app means the file is gone; a failure to ask is a different thing, and can be tried again.
  const [failed, setFailed] = useState<string>()
  const [attempt, setAttempt] = useState(0)
  const [zoom, setZoom] = useState(false)
  useEffect(() => {
    let live = true
    setFailed(undefined)
    api.runs
      .screenshot(runId, name)
      .then((url) => live && setSrc(url))
      .catch((error: unknown) => live && setFailed(errorMessage(error)))
    return () => {
      live = false
    }
  }, [runId, name, attempt])
  if (failed) return <ErrorState compact title="Could not load the screenshot" message={failed} onRetry={() => setAttempt((n) => n + 1)} />
  if (src === undefined) return <Skeleton width="12rem" height="8rem" />
  if (src === null) return <p className="device-run__shot device-run__shot--empty">This screenshot is no longer stored.</p>
  return (
    // A data: image cannot be opened in a new window (the app blocks it), so the click enlarges it in place.
    <button type="button" className={`device-run__shot${zoom ? ' device-run__shot--zoom' : ''}`} aria-pressed={zoom} title={zoom ? 'Show smaller' : 'Show larger'} onClick={() => setZoom((z) => !z)}>
      <img src={src} alt={`Screenshot ${name}`} />
    </button>
  )
}

/** A device step in the run: which device, what each action did, the screenshots, and the log (test output included). */
export function DeviceOutput({ runId, step }: { runId?: string; step: StepRun }) {
  const actions = step.deviceActions ?? []
  const shots = step.screenshots ?? []
  return (
    <div className="device-run">
      {step.web ? (
        <p className="device-run__device">
          <Icon name="globe" size={16} />
          <strong>{step.web.url}</strong>
          <span className="muted">{step.web.reused ? 'was already running' : `answered after ${(step.web.readyMs / 1000).toFixed(1)}s`}{step.web.keep === 'until-stopped' ? ' · stays up until you stop it from the project' : ''}</span>
        </p>
      ) : null}
      {(step.devices ?? (step.device ? [step.device] : [])).map((device) => (
        <p className="device-run__device" key={device.id}>
          <Icon name="phone" size={16} />
          <strong>{device.label}</strong>
          <span className="muted">{readiness(device)}</span>
        </p>
      ))}
      {actions.length > 0 ? (
        <ul className="device-run__actions" aria-label="What the step did">
          {actions.map((action, index) => (
            <li key={`${action.action}-${index}`} className={action.ok ? 'device-run__action' : 'device-run__action device-run__action--failed'}>
              <Icon name={action.ok ? 'checkCircle' : 'errorCircle'} size={16} />
              <span className="device-run__action-name">{action.platform ? `${PLATFORM_LABEL[action.platform]} · ` : ''}{ACTION_LABEL[action.action]}</span>
              <span className="faint">{(action.ms / 1000).toFixed(1)}s</span>
              {action.detail ? <span className="device-run__action-detail">{action.detail.split('\n')[0]}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {runId && shots.length > 0 ? (
        <div className="device-run__shots">
          {shots.map((shot) => (
            <Screenshot key={shot.name} runId={runId} name={shot.name} />
          ))}
        </div>
      ) : null}
      <TerminalOutput step={step} label="Device log" />
    </div>
  )
}
