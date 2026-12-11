import { Toaster, type ToastApi, type ToastData, type ToastStore } from '@nevespvasco/dark-ui-kit'
import { toastEntries } from '@/lib/toastEntries'
import { useToasts, type Toast } from '@/state/toasts'

/**
 * The app's toasts, drawn by the kit's toaster: the newest in front with older ones peeking out behind, timers that hold
 * while the stack is hovered or focused, and F8 to move focus into it. The queue itself (grouping, lifetimes, the
 * `toast.*` calls) stays in `state/toasts.ts`; this only shows it.
 */
const store: ToastStore = {
  // The kit dismisses through `toast.dismiss`; the app's store does the work.
  toast: { dismiss: (id?: string) => (id === undefined ? undefined : useToasts.getState().dismiss(Number(id))) } as unknown as ToastApi,
  subscribe: (listener) => useToasts.subscribe(listener),
  getSnapshot: (() => {
    // The same array while nothing changed: the kit reads it on every render.
    let source: Toast[] = []
    let entries: ToastData[] = []
    return (): ToastData[] => {
      const current = useToasts.getState().toasts
      if (current !== source) {
        source = current
        entries = toastEntries(current) as ToastData[]
      }
      return entries
    }
  })()
}

export function Toasts() {
  return <Toaster store={store} position="bottom-right" visibleToasts={3} className="toasts" />
}
