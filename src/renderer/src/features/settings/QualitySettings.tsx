import { CardHeader } from '@nevespvasco/dark-ui-kit'
import { useState } from 'react'
import type { QualityState } from '@shared/quality'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { Card } from '@/components/Card'
import { errorMessage } from '@/lib/errors'
import { useAsync } from '@/lib/hooks'
import { confirm } from '@/state/confirm'
import { toast } from '@/state/toasts'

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
 * token to handle here: the app keeps its own in the keychain.
 */
export function QualitySettings() {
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
      status.reload()
    } catch (e) {
      toast.error(kind === 'stop' ? 'Could not stop the server' : 'Could not set up the server', errorMessage(e))
      status.reload()
    } finally {
      setBusy(undefined)
    }
  }
  const canSetup = state === 'image-missing' || state === 'stopped' || state === 'starting' || state === 'no-token'
  return (
    <Card as="section" aria-label="Code quality">
      <CardHeader title="Code quality" />
      <p className="muted">
        A SonarQube server on this computer, in Docker, that checks your code for bugs, smells and duplicates. Nothing runs until you press Set up, and nothing leaves this computer.
      </p>
      {status.data && state ? (
        <p className="muted" role="status">
          <Badge tone={BADGE[state].tone} icon={state === 'ready' ? 'checkCircle' : 'alert'}>{BADGE[state].label}</Badge> {status.data.message}
        </p>
      ) : null}
      <div className="token-row">
        {state === 'ready' ? <Button variant="secondary" loading={busy === 'stop'} disabled={busy === 'setup'} onClick={() => void run('stop')}>Stop server</Button> : null}
        {canSetup ? <Button variant="primary" loading={busy === 'setup'} disabled={busy === 'stop'} onClick={() => void run('setup')}>{state === 'stopped' ? 'Start server' : 'Set up'}</Button> : null}
      </div>
    </Card>
  )
}
