import type { Run } from '@shared/domain'
import { api } from '@/api'
import { errorMessage } from '@/lib/errors'
import { confirm } from '@/state/confirm'
import { useRuns } from '@/state/runs'
import { toast } from '@/state/toasts'

/** Lists reload when a run finishes; archiving and deleting change them just the same. */
const refreshLists = (): void => useRuns.setState((s) => ({ finishedTick: s.finishedTick + 1 }))

export async function archiveRun(run: Run): Promise<void> {
  const restore = run.archivedAt !== undefined
  try {
    const result = await api.runs.archive([run.id], !restore)
    if (result.done === 0) {
      toast.info('Not changed', 'A run that is still going cannot be archived.')
      return
    }
    // No event says it: the copy on screen is updated here.
    useRuns.setState((s) => {
      const live = s.live[run.id]
      if (!live) return s
      const { archivedAt: _was, ...rest } = live.run
      return { live: { ...s.live, [run.id]: { ...live, run: restore ? rest : { ...rest, archivedAt: Date.now() } } } }
    })
    refreshLists()
    toast.success(restore ? 'Run restored' : 'Run archived', restore ? undefined : 'Find it in History with Archived.')
  } catch (error) {
    toast.error('Could not update the run', errorMessage(error))
  }
}

/** Asks, deletes, then calls `leave` before the run is forgotten, so the page never shows a run that is gone. */
export async function deleteRun(run: Run, leave: () => void): Promise<void> {
  const ok = await confirm({
    title: 'Delete this run?',
    message: 'The run and its full log are removed from History. This cannot be undone.',
    confirmLabel: 'Delete run',
    danger: true
  })
  if (!ok) return
  try {
    await api.runs.delete(run.id)
  } catch (error) {
    toast.error('Could not delete the run', errorMessage(error))
    return
  }
  leave()
  useRuns.setState((s) => {
    const { [run.id]: _gone, ...live } = s.live
    return { live }
  })
  refreshLists()
  toast.success('Run deleted')
}
