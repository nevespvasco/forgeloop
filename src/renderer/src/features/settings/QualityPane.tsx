import { Button } from '@/components/Button'
import { ErrorState } from '@/components/EmptyState'
import { SkeletonBlock } from '@/components/Skeleton'
import type { useQuality } from './useQuality'

export const QUALITY_TEXT = 'A SonarQube server on this computer, in Docker, that finds bugs, smells and duplicates. Nothing runs until you press the button, and nothing leaves this computer.'

/** What the server is doing, and its one button. */
export function QualityPane({ quality: { status, state, busy, run } }: { quality: ReturnType<typeof useQuality> }) {
  if (!status.data) {
    return status.error ? <ErrorState compact title="Could not check the server" message={status.error} onRetry={status.reload} /> : <SkeletonBlock rows={2} label="Checking the server" />
  }
  const canSetup = state === 'image-missing' || state === 'stopped' || state === 'starting' || state === 'no-token'
  return (
    <>
      <p role="status">{status.data.message}</p>
      <div>
        {state === 'ready' ? (
          <Button loading={busy === 'stop'} onClick={() => void run('stop')}>Stop server</Button>
        ) : canSetup ? (
          <Button variant="primary" loading={busy === 'setup'} onClick={() => void run('setup')}>{state === 'stopped' ? 'Start server' : 'Set up'}</Button>
        ) : (
          <Button icon="refresh" loading={status.loading} onClick={status.reload}>Check again</Button>
        )}
      </div>
    </>
  )
}
