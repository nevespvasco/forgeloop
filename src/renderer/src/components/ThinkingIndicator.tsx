import { useRef } from 'react'
import { formatElapsed, useNow } from '@/lib/clock'
import { ShimmerText } from './ShimmerText'

const PHASE_MS = 2200

/**
 * A wait with no output yet: a label that rolls through short phases, and the time spent so far. It reads the shared
 * clock, so any number of these cost one tick per second, and it is gone as soon as the first token arrives.
 * Announced once as a status; the rolling text itself is not read out on every change.
 */
export function ThinkingIndicator({ phases, label = 'Waiting for the first tokens' }: { phases: readonly string[]; label?: string }) {
  const startedAt = useRef(Date.now())
  const now = useNow()
  const elapsed = Math.max(0, now - startedAt.current)
  const phase = phases.length > 0 ? phases[Math.floor(elapsed / PHASE_MS) % phases.length] : undefined
  return (
    <p className="thinking" role="status">
      <span className="sr-only">{label}</span>
      <span aria-hidden="true">
        <ShimmerText>{phase ?? label}</ShimmerText>
        <span className="thinking__time">{formatElapsed(elapsed)}</span>
      </span>
    </p>
  )
}
