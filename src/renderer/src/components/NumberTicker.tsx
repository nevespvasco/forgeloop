import { useEffect, useRef, useState } from 'react'
import { prefersReducedMotion } from '@/lib/flip'
import { easeOutCubic, tweenValue } from '@/lib/numberTween'

const DURATION_MS = 320

/**
 * Shows a number that eases to its new value instead of jumping. `format` turns the in-between value into text, so the
 * same ticker serves counts, tokens and money. Under reduced motion, or when the value is not finite, it just shows it.
 * The text is the final value for assistive tech: the in-between frames are `aria-hidden`.
 */
export function NumberTicker({ value, format = (n) => String(n), digits = 0, className }: { value: number; format?: (n: number) => string; digits?: number; className?: string }) {
  const [shown, setShown] = useState(value)
  const from = useRef(value)

  useEffect(() => {
    if (!Number.isFinite(value) || prefersReducedMotion() || from.current === value) {
      from.current = value
      setShown(value)
      return
    }
    const start = performance.now()
    const origin = from.current
    let frame = 0
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / DURATION_MS)
      const next = tweenValue(origin, value, easeOutCubic(t), digits)
      from.current = next
      setShown(next)
      if (t < 1) frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [value, digits])

  return (
    <span className={className ? `ticker ${className}` : 'ticker'}>
      <span className="sr-only">{format(value)}</span>
      <span aria-hidden="true">{format(shown)}</span>
    </span>
  )
}
