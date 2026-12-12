/**
 * The two apps' marks as React, for the two renderers (the paths are in `shared/brand-marks.ts`). This folder is the one place where
 * `src/shared` holds React: both renderers need the same small pieces, and the Autopilot edition may not import `src/renderer`.
 * Nothing in `core` or `main` imports it.
 */
import { AUTOPILOT_MARK, FORGELOOP_MARK, MARK_VIEW_BOX } from '../brand-marks'

interface MarkProps {
  size?: number
  className?: string
}

/** Forgeloop Autopilot: a loop that closes on itself, with no human gate, and a heading needle. Fixed teal, whatever the theme accent. */
export function AutopilotMark({ size = 18, className }: MarkProps) {
  const m = AUTOPILOT_MARK
  return (
    <svg className={className} width={size} height={size} viewBox={MARK_VIEW_BOX} aria-hidden="true" focusable="false">
      <path d={m.ring} fill="none" stroke={m.ringColor} strokeWidth="24" />
      <path d={m.head} fill={m.ringColor} />
      <path d={m.needle} fill={m.needleColor} stroke={m.needleColor} strokeWidth="6" strokeLinejoin="round" />
    </svg>
  )
}

/** Forgeloop, in its fixed orange. (Its own window draws `LogoMark` from the theme's tokens instead.) */
export function ForgeloopMark({ size = 18, className }: MarkProps) {
  const m = FORGELOOP_MARK
  return (
    <svg className={className} width={size} height={size} viewBox={MARK_VIEW_BOX} aria-hidden="true" focusable="false">
      <path d={m.ring} fill="none" stroke={m.ringColor} strokeWidth="24" />
      <path d={m.head} fill={m.ringColor} />
      <rect x="145.28" y="50.23" width="24" height="24" rx="4" transform="rotate(45 157.28 62.23)" fill={m.gateColor} />
      <path d={m.spark} fill={m.sparkColor} />
    </svg>
  )
}
