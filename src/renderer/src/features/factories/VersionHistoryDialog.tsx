import { useState } from 'react'
import type { Factory } from '@shared/domain'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { ListRow } from '@/components/ListRow'
import { MetaRow } from '@/components/MetaRow'
import { Modal } from '@/components/Modal'
import { RelativeTime } from '@/components/RelativeTime'
import { SkeletonBlock } from '@/components/Skeleton'
import { errorMessage } from '@/lib/errors'
import { formatDateTime, pluralize } from '@/lib/format'
import { useAsync } from '@/lib/hooks'
import { useCatalog } from '@/state/catalog'
import { confirm } from '@/state/confirm'
import { toast } from '@/state/toasts'

/**
 * The earlier saved versions of a factory, newest first. Restoring puts that version's steps, models and budget back and
 * keeps trust, schedule and the project as they are now. The version it replaces is kept, so a restore can be undone.
 */
export function VersionHistoryDialog({ factory, open, onClose, onRestored }: { factory: Factory; open: boolean; onClose(): void; onRestored(): void }) {
  const { data, error, loading, reload } = useAsync(() => (open ? api.factories.versions(factory.id) : Promise.resolve([])), [open, factory.id, factory.updatedAt])
  const [busy, setBusy] = useState<string | undefined>(undefined)

  const restore = async (id: string, savedAt: number): Promise<void> => {
    const ok = await confirm({
      title: 'Restore this version?',
      message: `The steps, models and budget go back to how they were ${formatDateTime(savedAt)}. Trust, schedule and project stay as they are. The current version is kept, so you can go back.`,
      confirmLabel: 'Restore'
    })
    if (!ok) return
    setBusy(id)
    try {
      useCatalog.getState().upsertFactory(await api.factories.restoreVersion(factory.id, id))
      toast.success('Version restored')
      onRestored()
      onClose()
    } catch (e) {
      toast.error('Could not restore', errorMessage(e))
    } finally {
      setBusy(undefined)
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="Version history" description="Earlier saved shapes of this factory. A version is kept when a save changes its steps, models or budget." size="md" footer={<Button onClick={onClose}>Close</Button>}>
      {/* While loading, the answer from when the dialog was closed (an empty list) is not shown as "no versions". */}
      {loading ? <SkeletonBlock rows={4} label="Loading versions" /> : null}
      {error ? <ErrorState title="Could not load versions" message={error} onRetry={reload} compact /> : null}
      {!loading && data && data.length === 0 ? <EmptyState compact icon="history" title="No earlier versions yet" description="Change a step, a model or the budget and the version before it is kept here." /> : null}
      {!loading && data && data.length > 0 ? (
        <ul className="versions">
          {data.map((v) => (
            <ListRow
              key={v.id}
              title={<strong>{v.name}</strong>}
              meta={<MetaRow items={[pluralize(v.stepCount, 'step'), <RelativeTime key="when" at={v.savedAt} />]} />}
              trailing={
                <Button size="sm" icon="refresh" loading={busy === v.id} disabled={busy !== undefined && busy !== v.id} onClick={() => void restore(v.id, v.savedAt)}>
                  Restore
                </Button>
              }
            />
          ))}
        </ul>
      ) : null}
    </Modal>
  )
}
