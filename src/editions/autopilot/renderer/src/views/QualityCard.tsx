import { useState } from 'react'
import { Button, Callout } from '@nevespvasco/dark-ui-kit'
import type { QualityState } from '@shared/quality'
import { api } from '../api'
import { errorText, useLoad } from '../hooks'

const LABEL: Record<QualityState, string> = {
  ready: 'Ready',
  starting: 'Starting',
  stopped: 'Stopped',
  'image-missing': 'Not set up',
  'no-token': 'Finish set-up',
  'no-docker': 'Needs Docker',
  'low-map-count': 'Needs a system setting',
  'password-unknown': 'Needs attention'
}

/**
 * The local code quality server (ADR-0137): one press sets it up, one stops it. Autopilot never starts it by itself: unattended
 * work only uses a server that is already running.
 */
export function QualityCard() {
  const status = useLoad(() => api.quality.status())
  const [busy, setBusy] = useState<'setup' | 'stop'>()
  const [problem, setProblem] = useState<string | undefined>()
  const state = status.data?.state
  const run = async (kind: 'setup' | 'stop'): Promise<void> => {
    setBusy(kind)
    try {
      if (kind === 'stop') await api.quality.stop()
      else {
        // The one big download has its own confirmation, with its size.
        if (state === 'image-missing' && !window.confirm('The first set-up downloads the SonarQube image through Docker (about 1 GB) and starts it on this computer. Continue?')) return
        await api.quality.setup({ pull: state === 'image-missing' })
      }
      setProblem(undefined)
    } catch (error) {
      setProblem(errorText(error))
    } finally {
      setBusy(undefined)
      void status.reload()
    }
  }
  const canSetup = state === 'image-missing' || state === 'stopped' || state === 'starting' || state === 'no-token'
  return (
    <section className="ap-integrations" aria-label="Code quality">
      <h3>Code quality</h3>
      <p className="ap-muted">A SonarQube server on this computer, in Docker, that checks code for bugs, smells and duplicates. Nothing runs until you press Set up, and nothing leaves this computer.</p>
      {problem ? <Callout tone="danger">{problem}</Callout> : null}
      {status.data && state ? <p role="status"><strong>{LABEL[state]}.</strong> {status.data.message}</p> : null}
      <div>
        {state === 'ready' ? <Button variant="secondary" loading={busy === 'stop'} disabled={busy === 'setup'} onClick={() => void run('stop')}>Stop server</Button> : null}
        {canSetup ? <Button variant="primary" loading={busy === 'setup'} disabled={busy === 'stop'} onClick={() => void run('setup')}>{state === 'stopped' ? 'Start server' : 'Set up'}</Button> : null}
      </div>
    </section>
  )
}
