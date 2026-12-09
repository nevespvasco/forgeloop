import type { UpdateStatus } from '@shared/domain'
import { api } from '@/api'
import { errorMessage } from '@/lib/errors'
import { hotSingleton, hotStore } from './hot'
import { toast, useToasts } from './toasts'

interface UpdatesState {
  status: UpdateStatus | null
  /** Why the first status could not be read; cleared by any status that arrives. */
  statusError?: string
  set(status: UpdateStatus): void
}

export const useUpdates = hotStore<UpdatesState>(import.meta.hot, 'updates.store', (set) => ({
  status: null,
  set: (status) => set({ status, statusError: undefined })
}))

/** Reads the current update status once (on start, and when the user retries after a failure). */
export function loadUpdateStatus(): void {
  useUpdates.setState({ statusError: undefined })
  api.updates
    .status()
    .then((status) => {
      // A push that arrived meanwhile is newer than this answer.
      if (!useUpdates.getState().status) useUpdates.getState().set(status)
    })
    .catch((error: unknown) => {
      if (!useUpdates.getState().status) useUpdates.setState({ statusError: errorMessage(error) })
    })
}

function receive(status: UpdateStatus): void {
  const previous = useUpdates.getState().status
  useUpdates.getState().set(status)
  if (status.state.kind === 'ready' && previous?.state.kind !== 'ready') {
    useToasts.getState().push({
      kind: 'info',
      title: `Forgeloop ${status.state.version} is ready`,
      message: 'Restart to install it now, or it installs the next time you quit.',
      durationMs: 15_000,
      action: { label: 'Restart', run: () => void installUpdate() }
    })
  }
}

const sync = hotSingleton(import.meta.hot, 'updates.sync', () => ({ handler: undefined as ((s: UpdateStatus) => void) | undefined }))
sync.handler = receive

/** Subscribes to update status pushes and loads the current one. Returns unsubscribe. */
export function startUpdateSync(): () => void {
  const unsubscribe = api.onUpdateStatus((status) => sync.handler?.(status))
  loadUpdateStatus()
  return unsubscribe
}

export async function checkForUpdates(): Promise<void> {
  try {
    useUpdates.getState().set(await api.updates.check())
  } catch (error) {
    toast.error('Could not check for updates', errorMessage(error))
  }
}

export async function installUpdate(): Promise<void> {
  try {
    await api.updates.install()
  } catch (error) {
    toast.error('Could not install the update', errorMessage(error))
  }
}
