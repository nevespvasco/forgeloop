import { useEffect } from 'react'
import type { UnsavedKind } from '@shared/unsaved'
import { hotStore } from './hot'

/** Edits held by the page on screen. Drafts that outlive their page (a project's, a provider's) are read from their own stores. */
export const useUnsavedOnPage = hotStore<{ kinds: Partial<Record<UnsavedKind, boolean>> }>(import.meta.hot, 'unsaved.page', () => ({ kinds: {} }))

/** Says that the page holds unsaved edits of this kind, for as long as it is mounted and `active`. */
export function useReportUnsaved(kind: UnsavedKind, active: boolean): void {
  useEffect(() => {
    if (!active) return
    const mark = (on: boolean): void => useUnsavedOnPage.setState((s) => ({ kinds: { ...s.kinds, [kind]: on } }))
    mark(true)
    return () => mark(false)
  }, [kind, active])
}
