import { useEffect, useRef } from 'react'
import { confirm } from '@/state/confirm'
import { useReportUnsaved } from '@/state/unsaved'
import type { UnsavedKind } from '@shared/unsaved'

/** The part of the browser's Navigation API used here; the DOM types do not have it yet. */
interface LeaveEvent extends Event {
  destination: { url: string; sameDocument: boolean }
}

export interface LeaveQuestion {
  title: string
  message: string
  confirmLabel: string
}

/** Calls `onLeave` for every move inside the app, before the address changes: `stop()` keeps the page (false when the browser does not allow it). */
export function useBeforeNavigate(onLeave: (targetHash: string, stop: () => boolean) => void): void {
  const handler = useRef(onLeave)
  handler.current = onLeave
  useEffect(() => {
    const listen = (event: Event): void => {
      const { destination, cancelable } = event as LeaveEvent
      if (!destination.sameDocument) return
      handler.current(new URL(destination.url).hash, () => {
        if (cancelable) event.preventDefault()
        return cancelable
      })
    }
    const navigation = (window as unknown as { navigation?: EventTarget }).navigation
    navigation?.addEventListener('navigate', listen)
    return () => navigation?.removeEventListener('navigate', listen)
  }, [])
}

/**
 * Asks before anything leaves this page while `active`: the sidebar, a link or the command palette. Nothing is
 * unmounted while the question is open. Closing the window or quitting is asked by the main process, which is told `kind` is unsaved
 * (ADR-0179): never with `beforeunload`, which comes after the runs were stopped. Call the returned function before a move that should not ask (after a save).
 */
export function useLeaveGuard(kind: UnsavedKind, active: boolean, question: LeaveQuestion): () => void {
  const disarmed = useRef(false)
  const asking = useRef(false)
  useReportUnsaved(kind, active)
  useEffect(() => {
    if (active) disarmed.current = false
  }, [active])
  useBeforeNavigate((target, stop) => {
    if (!active || disarmed.current || target === window.location.hash || !stop() || asking.current) return
    asking.current = true
    void confirm({ ...question, danger: true }).then((leave) => {
      asking.current = false
      if (!leave) return
      disarmed.current = true
      window.location.hash = target
    })
  })
  return () => {
    disarmed.current = true
  }
}
