import { useEffect, useRef } from 'react'
import { confirm } from '@/state/confirm'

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
 * Asks before the window is closed while `active`. The desktop window shows no question of its own: a close that a page refuses just does
 * nothing, so the page asks and then closes the window itself.
 */
export function useCloseGuard(active: boolean, question: LeaveQuestion): void {
  const asked = useRef(question)
  asked.current = question
  useEffect(() => {
    if (!active) return
    let leaving = false
    let asking = false
    const onClose = (event: BeforeUnloadEvent): void => {
      if (leaving) return
      event.preventDefault()
      if (asking) return
      asking = true
      void confirm({ ...asked.current, danger: true }).then((leave) => {
        asking = false
        if (!leave) return
        leaving = true
        window.close()
      })
    }
    window.addEventListener('beforeunload', onClose)
    return () => window.removeEventListener('beforeunload', onClose)
  }, [active])
}

/**
 * Asks before anything leaves this page while `active`: the sidebar, a link, the command palette, or closing the window. Nothing is
 * unmounted while the question is open. Call the returned function before a move that should not ask (after a save).
 */
export function useLeaveGuard(active: boolean, question: LeaveQuestion): () => void {
  const disarmed = useRef(false)
  const asking = useRef(false)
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
  useCloseGuard(active, question)
  return () => {
    disarmed.current = true
  }
}
