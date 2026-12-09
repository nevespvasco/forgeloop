import { useLayoutEffect, useState, type ReactNode } from 'react'

/** A little longer than the CSS transition (`--dur-slow`, 200 ms), so the content is only removed once it has finished closing. */
export const COLLAPSE_MS = 240

/**
 * Opens and closes a region by sliding its height and fading it, instead of switching it on and off. The content stays
 * mounted while it closes and is removed after, so a closed region costs nothing and keeps no state. It starts the way it is
 * given (open stays open on first render: nothing animates when a page loads). Closed content is `inert` and hidden from
 * assistive technology. Reduced motion needs nothing here: the global rule in base.css shortens the transition to a brief fade.
 */
export function Collapse({ open, id, className, children }: { open: boolean; id?: string; className?: string; children: ReactNode }) {
  const [mounted, setMounted] = useState(open)
  const [shown, setShown] = useState(open)

  useLayoutEffect(() => {
    if (open) {
      setMounted(true)
      // Two frames: the closed state has to be drawn once before the open one, or there is nothing to animate from.
      let second = 0
      const first = requestAnimationFrame(() => {
        second = requestAnimationFrame(() => setShown(true))
      })
      return () => {
        cancelAnimationFrame(first)
        cancelAnimationFrame(second)
      }
    }
    setShown(false)
    const timer = window.setTimeout(() => setMounted(false), COLLAPSE_MS)
    return () => window.clearTimeout(timer)
  }, [open])

  return (
    <div id={id} className={`collapse${className ? ` ${className}` : ''}`} data-open={shown && open} inert={!open}>
      <div className="collapse__inner">{mounted ? children : null}</div>
    </div>
  )
}
