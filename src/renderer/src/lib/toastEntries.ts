/**
 * The app's toasts as the entries the kit's toaster draws (ADR-0084). Pure, so it is tested without React.
 * Relative imports only: the Vitest config has no `@/` alias.
 */

export interface ToastSource {
  id: number
  kind: 'success' | 'error' | 'warning' | 'info' | 'loading'
  title: string
  message?: string
  action?: { label: string; run: () => void }
  /** Milliseconds a reader has; undefined keeps the toast until it is dismissed (an error, a loading toast). */
  durationMs?: number
  /** Bumped on every update, so the kit restarts the timer and crossfades the text. */
  version: number
}

export interface ToastEntry {
  id: string
  title: string
  type: ToastSource['kind']
  description?: string
  action?: { label: string; onClick: () => void }
  duration: number
  rev: number
}

/**
 * Newest first, as the kit stacks them (the store keeps them oldest first). A toast without a lifetime lasts until
 * it is dismissed.
 */
export function toastEntries(toasts: readonly ToastSource[]): ToastEntry[] {
  return [...toasts].reverse().map((t) => ({
    id: String(t.id),
    title: t.title,
    type: t.kind,
    ...(t.message ? { description: t.message } : {}),
    ...(t.action ? { action: { label: t.action.label, onClick: t.action.run } } : {}),
    duration: t.durationMs ?? Number.POSITIVE_INFINITY,
    rev: t.version
  }))
}
