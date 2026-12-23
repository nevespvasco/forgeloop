import { useState } from 'react'
import type { QualityState } from '@shared/quality'
import { api } from '../../api'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { Button, ErrorNote, Row, Status } from '../../components/ui'
import { errorText, useLoad } from '../../hooks'
import type { Tone } from '../../lib/work'

const STATE: Record<QualityState, { label: string; tone: Tone }> = {
  ready: { label: 'Running', tone: 'success' },
  starting: { label: 'Starting', tone: 'info' },
  stopped: { label: 'Stopped', tone: 'neutral' },
  'image-missing': { label: 'Not set up', tone: 'neutral' },
  'no-token': { label: 'Set-up not finished', tone: 'warning' },
  'no-docker': { label: 'Needs Docker', tone: 'neutral' },
  'low-map-count': { label: 'Needs a system setting', tone: 'warning' },
  'password-unknown': { label: 'Needs attention', tone: 'warning' }
}

/**
 * The local code quality server (ADR-0137): one press sets it up, one stops it. Autopilot never starts it by itself: unattended
 * work only uses a server that is already running.
 */
export function QualityLine() {
  const status = useLoad(() => api.quality.status())
  const [busy, setBusy] = useState<'setup' | 'stop' | 'check' | undefined>()
  const [asking, setAsking] = useState(false)
  const [problem, setProblem] = useState<string | undefined>()
  const state = status.data?.state
  const run = async (kind: 'setup' | 'stop' | 'check'): Promise<void> => {
    setBusy(kind)
    try {
      if (kind === 'stop') await api.quality.stop()
      else if (kind === 'setup') await api.quality.setup({ pull: state === 'image-missing' })
      setProblem(undefined)
    } catch (error) {
      setProblem(errorText(error))
    } finally {
      await status.reload()
      setBusy(undefined)
    }
  }
  const canSetup = state === 'image-missing' || state === 'stopped' || state === 'no-token'
  return (
    <li>
      <Row
        label="Code quality server"
        hint={
          <>
            A SonarQube server on this computer, in Docker, that checks code for bugs, smells and duplicates. Nothing runs until you press Set up, and nothing leaves this computer.
            {status.data && state !== 'ready' && state !== 'image-missing' ? <span className="ap-state">{status.data.message}</span> : null}
          </>
        }
      >
        {state ? <Status tone={STATE[state].tone}>{STATE[state].label}</Status> : null}
        {state === 'ready' ? <Button loading={busy === 'stop'} onClick={() => void run('stop')}>Stop server</Button> : null}
        {canSetup ? <Button loading={busy === 'setup'} aria-label="Set up the code quality server" onClick={() => (state === 'image-missing' ? setAsking(true) : void run('setup'))}>Set up</Button> : null}
        {state && state !== 'ready' && !canSetup ? <Button loading={busy === 'check'} onClick={() => void run('check')}>Check again</Button> : null}
      </Row>
      {problem || status.error ? <div className="ap-item__below"><ErrorNote onRetry={() => void run('check')}>{problem ?? status.error}</ErrorNote></div> : null}
      <ConfirmDialog
        open={asking}
        title="Download the code quality server?"
        description="The first set-up downloads the SonarQube image through Docker (about 1 GB) and starts it on this computer."
        confirmLabel="Download and set up"
        // The download takes minutes: it goes on in the line, not behind an open dialog.
        onConfirm={() => void run('setup')}
        onClose={() => setAsking(false)}
      />
    </li>
  )
}
