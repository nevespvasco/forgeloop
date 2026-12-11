import { useEffect, useId, useRef, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { usePresence } from '@/lib/presence'
import { hotSingleton } from '@/state/hot'
import { IconButton } from './Button'

const FOCUSABLE =
  'a[href],button:not([disabled]),textarea:not([disabled]),input:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])'

/** A menu or list the kit opens in a portal on `body`, outside any dialog: its keys belong to it (ADR-0084). */
const KIT_LAYER = '[role="menu"], [role="listbox"], [data-radix-popper-content-wrapper]'

/** Open modals, topmost last; only the topmost reacts to Escape and Tab. */
const stack = hotSingleton(import.meta.hot, 'modal.stack', () => [] as symbol[])

function setPageInert(inert: boolean): void {
  const root = document.getElementById('root')
  if (!root) return
  if (inert) root.setAttribute('inert', '')
  else root.removeAttribute('inert')
}

export interface ModalProps {
  open: boolean
  onClose(): void
  title: string
  description?: string
  /** Id of body content that explains the dialog, for dialogs whose message is the body and not a subtitle. */
  describedBy?: string
  size?: 'sm' | 'md' | 'lg' | 'xl'
  children: ReactNode
  footer?: ReactNode
  /** Element to focus on open; defaults to the first focusable control. */
  initialFocus?: RefObject<HTMLElement | null>
  /** `palette` drops the header and pins the dialog near the top; `drawer` is a full-height panel on the right. */
  variant?: 'dialog' | 'palette' | 'drawer'
}

export function Modal({ open, onClose, title, description, describedBy, size = 'md', children, footer, initialFocus, variant = 'dialog' }: ModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const titleId = useId()
  const descId = useId()
  const { mounted, closing } = usePresence(open)
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  useEffect(() => {
    if (!open) return
    const token = Symbol('modal')
    stack.push(token)
    setPageInert(true)
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const dialog = dialogRef.current
    // Prefer the dialog's content over the header's close button.
    const target =
      initialFocus?.current ??
      dialog?.querySelector<HTMLElement>('[data-autofocus]') ??
      dialog?.querySelector<HTMLElement>(`.modal__body :is(${FOCUSABLE})`) ??
      dialog?.querySelector<HTMLElement>(`.modal__footer :is(${FOCUSABLE})`) ??
      dialog
    target?.focus()

    const onKeyDown = (event: KeyboardEvent): void => {
      if (stack[stack.length - 1] !== token) return
      if (event.target instanceof Element && event.target.closest(KIT_LAYER)) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        closeRef.current()
        return
      }
      if (event.key !== 'Tab' || !dialog) return
      const items = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null)
      const first = items[0]
      const last = items[items.length - 1]
      if (!first || !last) {
        event.preventDefault()
        return
      }
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog)) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      stack.splice(stack.indexOf(token), 1)
      if (stack.length === 0) setPageInert(false)
      if (previouslyFocused?.isConnected) previouslyFocused.focus()
    }
    // Focus is only managed when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  if (!mounted) return null
  return createPortal(
    <div
      className={`modal-backdrop modal-backdrop--${variant}`}
      data-closing={closing || undefined}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        ref={dialogRef}
        className={`modal modal--${size} modal--${variant}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descId : describedBy}
        tabIndex={-1}
      >
        {variant !== 'palette' ? (
          <header className="modal__header">
            <div>
              <h2 id={titleId} className="modal__title">{title}</h2>
              {description ? <p id={descId} className="modal__description">{description}</p> : null}
            </div>
            <IconButton icon="x" label="Close" onClick={onClose} size="sm" />
          </header>
        ) : (
          <h2 id={titleId} className="sr-only">{title}</h2>
        )}
        <div className="modal__body">{children}</div>
        {footer ? <footer className="modal__footer">{footer}</footer> : null}
      </div>
    </div>,
    document.body
  )
}
