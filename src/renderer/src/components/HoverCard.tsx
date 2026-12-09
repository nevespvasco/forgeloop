import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { placeBelow } from '@/lib/placement'

const DELAY_MS = 400

/**
 * A small preview that appears beside something you hover or focus. It only adds detail that is also available by
 * opening the thing: it is not announced, not clickable, and gone on Escape, scroll or leaving. Use `Tooltip` for a
 * one-line label.
 */
export function HoverCard({ content, children }: { content: ReactNode; children: ReactNode }) {
  const hostRef = useRef<HTMLSpanElement>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const timer = useRef(0)
  const [open, setOpen] = useState(false)
  const [at, setAt] = useState<{ left: number; top: number }>()

  const show = (): void => {
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setOpen(true), DELAY_MS)
  }
  const hide = (): void => {
    window.clearTimeout(timer.current)
    setOpen(false)
    setAt(undefined)
  }
  useEffect(() => () => window.clearTimeout(timer.current), [])

  useLayoutEffect(() => {
    if (!open) return
    const host = hostRef.current?.getBoundingClientRect()
    const card = cardRef.current?.getBoundingClientRect()
    if (!host || !card) return
    setAt(placeBelow({ left: host.left, top: host.top, width: host.width, height: host.height }, card, { width: window.innerWidth, height: window.innerHeight }))
  }, [open])

  // The card follows whatever control is inside (a button, a link): it listens on the wrapper, which is not itself a control.
  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') hide()
    }
    host.addEventListener('mouseenter', show)
    host.addEventListener('mouseleave', hide)
    host.addEventListener('focusin', show)
    host.addEventListener('focusout', hide)
    host.addEventListener('pointerdown', hide)
    host.addEventListener('keydown', onKey)
    return () => {
      host.removeEventListener('mouseenter', show)
      host.removeEventListener('mouseleave', hide)
      host.removeEventListener('focusin', show)
      host.removeEventListener('focusout', hide)
      host.removeEventListener('pointerdown', hide)
      host.removeEventListener('keydown', onKey)
    }
    // show and hide only touch refs and state setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!open) return
    window.addEventListener('scroll', hide, true)
    window.addEventListener('resize', hide)
    return () => {
      window.removeEventListener('scroll', hide, true)
      window.removeEventListener('resize', hide)
    }
  }, [open])

  return (
    <span ref={hostRef} className="hovercard-host">
      {children}
      {open
        ? createPortal(
            <div ref={cardRef} className="hovercard" aria-hidden="true" style={at ? { left: at.left, top: at.top } : { left: 0, top: 0, visibility: 'hidden' }}>
              {content}
            </div>,
            document.body
          )
        : null}
    </span>
  )
}
