/**
 * A loading mark built from the logo: work runs round the loop (the bright segment), reaches the human gate (the diamond
 * lights up) and the spark of model output at the centre pulses while the model thinks. Same geometry and theme tokens as
 * `LogoMark`. Decorative: the caller's `role="status"` container says what is happening. With reduced motion the segment
 * is hidden and the whole mark stays still (see `.logo-loader__run` in components.css).
 */
const LOOP = 'M174.28 72.85 A72 72 0 1 1 115.50 57.09'

export function LogoLoader({ size = 56, className }: { size?: number; className?: string }) {
  return (
    <svg
      className={['logo-loader', className].filter(Boolean).join(' ')}
      width={size}
      height={size}
      viewBox="38 30 180 180"
      aria-hidden="true"
      focusable="false"
    >
      {/* the loop at rest, and the arrow it ends in */}
      <path d={LOOP} fill="none" stroke="var(--accent-line)" strokeWidth="24" />
      <path d="M110.37 36.67 L135.2 53.6 L117.67 78.03 Z" fill="var(--accent-line)" className="logo-loader__arrow" />
      {/* the work running round it */}
      <path className="logo-loader__run" d={LOOP} pathLength="1" fill="none" stroke="var(--accent)" strokeWidth="24" strokeLinecap="round" />
      {/* the human gate */}
      <rect className="logo-loader__gate" x="145.28" y="50.23" width="24" height="24" rx="4" transform="rotate(45 157.28 62.23)" fill="var(--text)" />
      {/* the spark */}
      <path
        className="logo-loader__spark"
        d="M128 88 C131.5 116 140 124.5 168 128 C140 131.5 131.5 140 128 168 C124.5 140 116 131.5 88 128 C116 124.5 124.5 116 128 88 Z"
        fill="var(--accent-strong)"
      />
    </svg>
  )
}
