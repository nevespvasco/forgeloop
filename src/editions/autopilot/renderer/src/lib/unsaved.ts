import { useEffect } from 'react'
import { UNSAVED_KINDS, type UnsavedKind } from '@shared/unsaved'
import { api } from '../api'

/** Every form on screen that holds something not saved. Two forms can hold the same kind (a project's setup and a value being typed for it). */
const held = new Set<{ kind: UnsavedKind }>()
let sent = ''

function send(): void {
  const kinds = UNSAVED_KINDS.filter((kind) => [...held].some((h) => h.kind === kind))
  if (kinds.join() === sent) return
  sent = kinds.join()
  api.setUnsaved(kinds)
}

/** Says that a form holds unsaved edits of this kind, until the returned function is called. The main process is told only when the kinds change. */
export function holdUnsaved(kind: UnsavedKind): () => void {
  const mine = { kind }
  held.add(mine)
  send()
  return () => {
    if (held.delete(mine)) send()
  }
}

/**
 * Keeps the main process told while the form is on screen and `active`, so it can ask before the window closes, the app quits or an
 * update installs (ADR-0179). Never with `beforeunload`: it comes after the services stopped.
 */
export function useReportUnsaved(kind: UnsavedKind, active: boolean): void {
  useEffect(() => (active ? holdUnsaved(kind) : undefined), [kind, active])
}
