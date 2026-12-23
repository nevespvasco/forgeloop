import { useState } from 'react'
import type { QualityState } from '@shared/quality'
import { api } from '@/api'
import { errorMessage } from '@/lib/errors'
import { useAsync } from '@/lib/hooks'
import { confirm } from '@/state/confirm'
import { toast } from '@/state/toasts'

/** The state in a few words, and whether it needs something from the person. */
export const QUALITY_STATE: Record<QualityState, { label: string; warn?: true }> = {
  ready: { label: 'Ready' },
  starting: { label: 'Starting' },
  stopped: { label: 'Stopped' },
  'image-missing': { label: 'Not set up' },
  'no-token': { label: 'Finish set-up', warn: true },
  'no-docker': { label: 'Needs Docker', warn: true },
  'low-map-count': { label: 'Needs a system setting', warn: true },
  'password-unknown': { label: 'Needs attention', warn: true }
}

/**
 * The local code quality server (ADR-0137): one button sets it up, one stops it. Nothing runs until a press, and there is no login or
 * token to handle here: the app keeps its own.
 */
export function useQuality() {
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
  return { status, state, busy, run }
}
