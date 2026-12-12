import { AUTOPILOT_MARK, MARK_VIEW_BOX } from '@shared/brand-marks'

/**
 * The mark of Forgeloop Autopilot, simplified for small sizes: a loop that closes on itself with no human gate, and the heading
 * needle at its centre. Fixed teal rather than the theme accent, so it always reads as a different app from the orange Forgeloop.
 */
export function AutopilotMark({ size = 18, className }: { size?: number; className?: string }) {
  const m = AUTOPILOT_MARK
  return (
    <svg className={className} width={size} height={size} viewBox={MARK_VIEW_BOX} aria-hidden="true" focusable="false">
      <path d={m.ring} fill="none" stroke={m.ringColor} strokeWidth="24" />
      <path d={m.head} fill={m.ringColor} />
      <path d={m.needle} fill={m.needleColor} stroke={m.needleColor} strokeWidth="6" strokeLinejoin="round" />
    </svg>
  )
}
