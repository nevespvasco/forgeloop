import type { UnsavedKind } from '@shared/unsaved'

/**
 * Whether the window may close, or the app quit, with edits that are not saved (ADR-0179). It only knows and asks; whoever wants to
 * leave asks it *before* anything is shut down or installed. No Electron here, so every path is tested without it.
 */
export interface LeaveGuard {
  /** What the page says is not saved. */
  report(unsaved: UnsavedKind[]): void
  /** Leaving now would lose something nobody has agreed to lose. */
  holds(): boolean
  /** True when it is fine to leave: nothing is unsaved, or the person discards it. Asking twice at once is one question. */
  mayLeave(): Promise<boolean>
  /** The app is leaving: from here on nothing asks, whatever the page still reports. */
  release(): void
  /** Leaving did not happen (an install failed): ask again next time. */
  rearm(): void
  /** The page is gone, and its edits with it. */
  reset(): void
}

export function createLeaveGuard(ask: (unsaved: readonly UnsavedKind[]) => Promise<boolean>): LeaveGuard {
  let unsaved: UnsavedKind[] = []
  let released = false
  let asking: Promise<boolean> | undefined
  const holds = (): boolean => !released && unsaved.length > 0
  return {
    report: (next) => void (unsaved = next),
    holds,
    mayLeave() {
      if (!holds()) return Promise.resolve(true)
      asking ??= ask(unsaved).finally(() => {
        asking = undefined
      })
      return asking
    },
    release: () => void (released = true),
    rearm: () => void (released = false),
    reset() {
      unsaved = []
      released = false
    }
  }
}
