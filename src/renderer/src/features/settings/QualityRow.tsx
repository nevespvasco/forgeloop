import { useState } from 'react'
import type { QualityState } from '@shared/quality'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { ErrorState } from '@/components/EmptyState'
import { errorMessage } from '@/lib/errors'
import { useAsync } from '@/lib/hooks'
import { confirm } from '@/state/confirm'
import { toast } from '@/state/toasts'
import { IntegrationRow } from './IntegrationRow'

const BADGE: Record<QualityState, { label: string; tone: 'success' | 'warning' | 'neutral' }> = {
  ready: { label: 'Ready', tone: 'success' },
  starting: { label: 'Starting', tone: 'warning' },
  stopped: { label: 'Stopped', tone: 'neutral' },
  'image-missing': { label: 'Not set up', tone: 'neutral' },
  'no-token': { label: 'Finish set-up', tone: 'warning' },
  'no-docker': { label: 'Needs Docker', tone: 'warning' },
  'low-map-count': { label: 'Needs a system setting', tone: 'warning' },
  'password-unknown': { label: 'Needs attention', tone: 'warning' }
}

/**
 * The local code quality server (ADR-0137): one button sets it up, one stops it. Nothing runs until a press, and there is no login or
 * token to handle here: the app keeps its own.
 */
export function QualityRow() {
  const status = useAsync(() => api.quality.status(), [])
  const [busy, setBusy] = useState<'setup' | 'stop'>()
  const state = status.data?.state
  const run = async (kind: 'setup' | 'stop'): Promise<void> => {
    setBusy(kind)
    try {
      if (kind === 'stop') await api.quality.stop()
      else {
        let pull = false
        if (state === 'image-missing') {
          pull = await confirm({
            title: 'Download SonarQube?',
            message: 'The first set-up downloads the SonarQube image through Docker (about 1 GB) and starts it on this computer. It only listens on this computer. You can stop it any time.',
            confirmLabel: 'Download and set up'
          })
          if (!pull) return
        }
        await api.quality.setup({ pull })
      }
    } catch (e) {
      toast.error(kind === 'stop' ? 'Could not stop the server' : 'Could not set up the server', errorMessage(e))
    } finally {
      status.reload()
      setBusy(undefined)
    }
  }
  const canSetup = state === 'image-missing' || state === 'stopped' || state === 'starting' || state === 'no-token'
  const button =
    state === 'ready' ? (
      <Button size="sm" loading={busy === 'stop'} onClick={() => void run('stop')}>Stop server</Button>
    ) : canSetup ? (
      <Button size="sm" loading={busy === 'setup'} onClick={() => void run('setup')}>{state === 'stopped' ? 'Start server' : 'Set up'}</Button>
    ) : status.data ? (
      <Button size="sm" icon="refresh" loading={status.loading} onClick={status.reload}>Check again</Button>
    ) : null
  return (
    <IntegrationRow
      icon="shield"
      name="Code quality"
      description="A SonarQube server on this computer, in Docker, that finds bugs, smells and duplicates. Nothing runs until you press the button, and nothing leaves this computer."
      badge={state ? BADGE[state] : undefined}
      action={button}
      note={status.error && !status.data ? <ErrorState compact title="Could not check the server" message={status.error} onRetry={status.reload} /> : status.data ? <p className="muted" role="status">{status.data.message}</p> : null}
    />
  )
}
