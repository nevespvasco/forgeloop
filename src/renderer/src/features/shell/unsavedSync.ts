import { UNSAVED_KINDS, type UnsavedKind } from '@shared/unsaved'
import { api } from '@/api'
import { useProjectDrafts } from '@/features/projects/projectDraft'
import { useProviderDraft } from '@/features/settings/providerDraft'
import { useCatalog } from '@/state/catalog'
import { useUnsavedOnPage } from '@/state/unsaved'

/** Everything a person typed and has not saved, wherever it is kept. A deleted or archived project's edits can no longer be saved, so they do not count. */
export function unsavedKinds(): UnsavedKind[] {
  const { kinds } = useUnsavedOnPage.getState()
  const { edits } = useProjectDrafts.getState()
  const held: Record<UnsavedKind, boolean> = {
    project: useCatalog.getState().projects.data.some((p) => p.archivedAt === undefined && edits[p.id] !== undefined),
    template: !!kinds.template,
    memory: !!kinds.memory,
    provider: !!kinds.provider || useProviderDraft.getState().draft !== null,
    integration: !!kinds.integration
  }
  return UNSAVED_KINDS.filter((kind) => held[kind])
}

/** Keeps the main process told what is unsaved, so it can ask before the window closes or the app quits (ADR-0179). Returns stop. */
export function startUnsavedSync(): () => void {
  let sent = ''
  const send = (): void => {
    const kinds = unsavedKinds()
    if (kinds.join() === sent) return
    sent = kinds.join()
    api.setUnsaved(kinds)
  }
  send()
  const stops = [useUnsavedOnPage, useProjectDrafts, useProviderDraft, useCatalog].map((store) => store.subscribe(send))
  return () => stops.forEach((stop) => stop())
}
