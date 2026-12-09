import { useLayoutEffect, useRef, type RefObject } from 'react'

export interface Point {
  x: number
  y: number
}

/** How far each element that was already on screen has moved. Elements that are new, or that did not move, are left out. */
export function flipDeltas(prev: ReadonlyMap<string, Point>, next: ReadonlyMap<string, Point>, threshold = 0.5): Map<string, Point> {
  const out = new Map<string, Point>()
  for (const [key, now] of next) {
    const before = prev.get(key)
    if (!before) continue
    const dx = before.x - now.x
    const dy = before.y - now.y
    if (Math.abs(dx) >= threshold || Math.abs(dy) >= threshold) out.set(key, { x: dx, y: dy })
  }
  return out
}

export const prefersReducedMotion = (): boolean =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

const MOVE_MS = 260 // a FLIP move; WAAPI cannot read CSS tokens cheaply
const HIGHLIGHT_MS = 1100
const MOVE_ID = 'flip-move'

/**
 * Slides the children of `containerRef` that carry `data-flip-key` from where they were to where they now are
 * (FLIP). Call it with a `signature` that changes whenever the order or grouping can change; the layout has already
 * happened by then, so the rows are put back with a transform and released to their real place. A moved row also gets a
 * brief neutral wash so the eye can follow it. Does nothing when the user asks for reduced motion.
 */
export function useFlipList(containerRef: RefObject<HTMLElement | null>, signature: string): void {
  const positions = useRef(new Map<string, Point>())

  useLayoutEffect(() => {
    const container = containerRef.current
    if (!container) return
    const rows = [...container.querySelectorAll<HTMLElement>('[data-flip-key]')]
    // A move still running would pollute the measurement below: stop it, the row is already where it belongs.
    for (const row of rows) for (const animation of row.getAnimations()) if (animation.id === MOVE_ID) animation.cancel()

    const box = container.getBoundingClientRect()
    const next = new Map<string, Point>()
    for (const row of rows) {
      const rect = row.getBoundingClientRect()
      next.set(row.dataset.flipKey ?? '', { x: rect.left - box.left, y: rect.top - box.top })
    }

    if (!prefersReducedMotion()) {
      const moved = flipDeltas(positions.current, next)
      for (const row of rows) {
        const delta = moved.get(row.dataset.flipKey ?? '')
        if (!delta) continue
        row.animate(
          [{ transform: `translate(${delta.x}px, ${delta.y}px)` }, { transform: 'translate(0, 0)' }],
          { id: MOVE_ID, duration: MOVE_MS, easing: 'cubic-bezier(0.2, 0.7, 0.2, 1)' }
        )
        row.animate(
          [{ boxShadow: 'inset 0 0 0 999px var(--bg-active)' }, { boxShadow: 'inset 0 0 0 999px transparent' }],
          { duration: HIGHLIGHT_MS, easing: 'ease-out' }
        )
      }
    }
    positions.current = next
  }, [containerRef, signature])
}
