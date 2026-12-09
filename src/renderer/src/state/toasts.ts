import { errorMessage } from '../lib/errors'
import { hotSingleton, hotStore } from './hot'

export type ToastKind = 'success' | 'error' | 'warning' | 'info' | 'loading'

export interface Toast {
  id: number
  kind: ToastKind
  title: string
  message?: string
  action?: { label: string; run: () => void }
  /**
   * How long it stays, in ms of time someone could read it (the timer pauses while the stack is hovered or focused and
   * while the window is hidden). Undefined keeps it until dismissed: errors carry the reason someone needs to read, and a
   * loading toast waits for its work.
   */
  durationMs?: number
  /** Bumped on every update, so the timer restarts and the text crossfades. */
  version: number
  /**
   * Toasts of the same kind and group are one toast that counts: the next one updates it in place (title from
   * `groupTitle(count)`, message from the latest) instead of piling up, e.g. ten skills trusted in a row.
   */
  group?: string
  groupTitle?: (count: number) => string
  /** How much this toast adds to the group's count (a batch adds its size). Defaults to 1. */
  groupStep?: number
  count?: number
}

type NewToast = Omit<Toast, 'id' | 'version' | 'durationMs' | 'count'> & { durationMs?: number }

interface ToastState {
  toasts: Toast[]
  push(toast: NewToast): number
  update(id: number, patch: Partial<NewToast>): void
  dismiss(id: number): void
}

const counter = hotSingleton(import.meta.hot, 'toasts.counter', () => ({ next: 1 }))
export const TOAST_LIFETIME_MS: Record<ToastKind, number | undefined> = {
  success: 4000,
  info: 5000,
  warning: 9000,
  error: undefined,
  loading: undefined
}
/** Kept in memory; older ones are dropped. How many show at once is the view's business (`visibleToasts`). */
const MAX_KEPT = 5

function lifetime(kind: ToastKind, durationMs: number | undefined): number | undefined {
  return durationMs ?? TOAST_LIFETIME_MS[kind]
}

export const useToasts = hotStore<ToastState>(import.meta.hot, 'toasts', (set, get) => ({
  toasts: [],
  push: (toast) => {
    // A repeated notification (e.g. the same validation hint) is not stacked: the one showing restarts instead.
    if (toast.group) {
      const grouped = get().toasts.find((t) => t.kind === toast.kind && t.group === toast.group)
      if (grouped) {
        const count = (grouped.count ?? 1) + (toast.groupStep ?? 1)
        get().update(grouped.id, { ...toast, title: toast.groupTitle ? toast.groupTitle(count) : toast.title })
        set((s) => ({ toasts: s.toasts.map((t) => (t.id === grouped.id ? { ...t, count } : t)) }))
        return grouped.id
      }
    }
    const same = get().toasts.find((t) => t.kind === toast.kind && t.title === toast.title && t.message === toast.message)
    if (same) {
      get().update(same.id, {})
      return same.id
    }
    const id = counter.next++
    const next: Toast = {
      ...toast,
      id,
      version: 0,
      durationMs: lifetime(toast.kind, toast.durationMs),
      ...(toast.group ? { count: toast.groupStep ?? 1 } : {})
    }
    set((s) => ({ toasts: [...s.toasts.slice(-(MAX_KEPT - 1)), next] }))
    return id
  },
  update: (id, patch) =>
    set((s) => ({
      toasts: s.toasts.map((t) => {
        if (t.id !== id) return t
        const kind = patch.kind ?? t.kind
        const durationMs = 'durationMs' in patch || patch.kind ? lifetime(kind, patch.durationMs) : t.durationMs
        return { ...t, ...patch, kind, durationMs, version: t.version + 1 }
      })
    })),
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }))
}))

/** The newest `max` toasts, unless the stack is open (hovered or focused), in which case all of them; plus how many are folded away. */
export function visibleToasts<T>(toasts: readonly T[], open: boolean, max = 3): { shown: T[]; hidden: number } {
  if (open || toasts.length <= max) return { shown: [...toasts], hidden: 0 }
  return { shown: toasts.slice(-max), hidden: toasts.length - max }
}

const push = (toast: NewToast): number => useToasts.getState().push(toast)

export const toast = {
  success: (title: string, message?: string) => push({ kind: 'success', title, message }),
  /** A success that merges with the previous one of the same group: `title(1)` first, then `title(n)` with the latest message. */
  successGrouped: (group: string, title: (count: number) => string, message?: string, by = 1) =>
    push({ kind: 'success', title: title(by), message, group, groupTitle: title, groupStep: by }),
  error: (title: string, message?: string, action?: Toast['action']) => push({ kind: 'error', title, message, action }),
  warning: (title: string, message?: string, action?: Toast['action']) => push({ kind: 'warning', title, message, action }),
  info: (title: string, message?: string) => push({ kind: 'info', title, message }),
  /** A change that can be taken back: stays long enough to notice the Undo button. */
  undoable: (title: string, message: string | undefined, undo: () => void) =>
    push({ kind: 'info', title, message, durationMs: 10_000, action: { label: 'Undo', run: undo } }),
  /**
   * One toast for a piece of work: a spinner while it runs, then it turns into the result in place. Returns the
   * promise's own value (or rethrows), so callers can await it as before.
   */
  promise: async <T>(
    work: Promise<T>,
    text: { loading: string; success: string | ((value: T) => string); error?: string }
  ): Promise<T> => {
    const id = push({ kind: 'loading', title: text.loading })
    try {
      const value = await work
      useToasts.getState().update(id, {
        kind: 'success',
        title: typeof text.success === 'function' ? text.success(value) : text.success,
        message: undefined
      })
      return value
    } catch (error) {
      useToasts.getState().update(id, { kind: 'error', title: text.error ?? 'That did not work', message: errorMessage(error) })
      throw error
    }
  }
}
