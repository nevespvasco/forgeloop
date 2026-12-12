import { FORGELOOP_MARK, MARK_VIEW_BOX } from '@shared/brand-marks'

/**
 * The mark of Forgeloop (the other app), simplified for small sizes, in its fixed brand colours: Autopilot's own theme has a
 * different accent. The edition never imports `src/renderer`, so it draws from the shared paths.
 */
export function ForgeloopMark({ size = 18, className }: { size?: number; className?: string }) {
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
