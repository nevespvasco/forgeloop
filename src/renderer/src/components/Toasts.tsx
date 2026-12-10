import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { useLeaving } from '@/lib/presence'
import { useToasts, visibleToasts, type Toast, type ToastKind } from '@/state/toasts'
import { IconButton } from './Button'
import { Icon, type IconName } from './Icon'
import { Spinner } from './Spinner'

const ICONS: Record<Exclude<ToastKind, 'loading'>, IconName> = {
  success: 'checkCircle',
  error: 'errorCircle',
  warning: 'alert',
  info: 'info'
}

/** True while the window is hidden: nobody can read a toast then, so its timer waits. */
function useDocumentHidden(): boolean {
  const [hidden, setHidden] = useState(() => document.visibilityState === 'hidden')
  useEffect(() => {
    const onChange = (): void => setHidden(document.visibilityState === 'hidden')
    document.addEventListener('visibilitychange', onChange)
    return () => document.removeEventListener('visibilitychange', onChange)
  }, [])
  return hidden
}

/**
 * Counts down only the time the toast could be read. Restarts when the toast is updated (`version`), so a loading toast
 * that turns into a result gets its full time.
 */
function useToastTimer(toast: Toast, paused: boolean, onExpire: () => void): void {
  const remaining = useRef(toast.durationMs)
  const expire = useRef(onExpire)
  expire.current = onExpire
  useEffect(() => {
    remaining.current = toast.durationMs
  }, [toast.version, toast.durationMs])
  useEffect(() => {
    if (paused || remaining.current === undefined) return
    const started = Date.now()
    const timer = window.setTimeout(() => expire.current(), remaining.current)
    return () => {
      window.clearTimeout(timer)
      if (remaining.current !== undefined) remaining.current = Math.max(0, remaining.current - (Date.now() - started))
    }
  }, [paused, toast.version, toast.durationMs])
}

function ToastItem({
  toast: t,
  leaving,
  paused,
  depth,
  onDismiss
}: {
  toast: Toast
  leaving: boolean
  paused: boolean
  /** 0 for the newest; older ones sit behind it while the stack is closed. */
  depth: number
  onDismiss(): void
}) {
  useToastTimer(t, paused || leaving, onDismiss)
  const timed = t.durationMs !== undefined
  return (
    <div
      className={`toast toast--${t.kind}`}
      data-closing={leaving || undefined}
      data-depth={depth}
      aria-hidden={depth > 0 || undefined}
      role={t.kind === 'error' ? 'alert' : 'status'}
      aria-busy={t.kind === 'loading' || undefined}
    >
      <span key={t.kind} className="toast__icon">
        {t.kind === 'loading' ? <Spinner size={16} /> : <Icon name={ICONS[t.kind]} size={18} />}
      </span>
      <div key={t.version} className="toast__text">
        <div className="toast__title">{t.title}</div>
        {t.message ? <div className="toast__message">{t.message}</div> : null}
      </div>
      {t.action ? (
        <button
          type="button"
          className="toast__action"
          onClick={() => {
            t.action?.run()
            onDismiss()
          }}
        >
          {t.action.label}
        </button>
      ) : null}
      <IconButton icon="x" label="Dismiss notification" size="sm" onClick={onDismiss} />
      {timed ? (
        <span
          key={`timer-${t.version}`}
          className="toast__timer"
          aria-hidden="true"
          data-paused={paused || undefined}
          style={{ '--toast-life': `${t.durationMs}ms` } as CSSProperties}
        />
      ) : null}
    </div>
  )
}

/**
 * The notification stack. The newest shows in full with the older ones piled behind it; focusing it opens the rest and holds every timer (hovering holds the timers only), and F8
 * moves focus into it from anywhere (Escape hands focus back). A thin line under each timed toast shows the time left.
 */
export function Toasts() {
  const toasts = useToasts((s) => s.toasts)
  const dismiss = useToasts((s) => s.dismiss)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const hidden = useDocumentHidden()
  const region = useRef<HTMLDivElement>(null)
  const returnFocus = useRef<HTMLElement | null>(null)
  // Hovering only holds the timers; the pile opens with the keyboard (F8 / focus), never by pointing at it.
  const open = focused
  // Stable while nothing changes: `useLeaving` keys its exit timer on this array's identity.
  const { shown: visible, hidden: folded } = useMemo(() => visibleToasts(toasts, open), [toasts, open])
  const shown = useLeaving(visible, (t) => String(t.id))

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'F8' || !region.current || toasts.length === 0) return
      event.preventDefault()
      returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
      region.current.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [toasts.length])

  // The last toast leaving must not strand the pointer state: an empty stack is not hovered.
  useEffect(() => {
    if (toasts.length === 0) setHovered(false)
  }, [toasts.length])

  return createPortal(
    <div
      ref={region}
      className="toasts"
      role="region"
      aria-label="Notifications (F8)"
      tabIndex={-1}
      data-open={open || undefined}
      data-pile={(!open && toasts.length > 1) || undefined}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false)
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return
        event.stopPropagation()
        returnFocus.current?.focus()
        returnFocus.current = null
      }}
    >
      {folded > 0 ? (
        <span className="toasts__more" aria-live="off">
          {folded} more
        </span>
      ) : null}
      {shown.map(({ item: t, leaving }, index) => (
        <ToastItem
          key={t.id}
          toast={t}
          leaving={leaving}
          paused={hovered || open || hidden}
          depth={open ? 0 : shown.length - 1 - index}
          onDismiss={() => dismiss(t.id)}
        />
      ))}
    </div>,
    document.body
  )
}
