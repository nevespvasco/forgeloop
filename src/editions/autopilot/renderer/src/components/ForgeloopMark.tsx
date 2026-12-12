/**
 * The Forgeloop mark (the other app), simplified for small sizes. Same artwork as the assisted app's LogoMark with its colours
 * fixed to the brand orange, because Autopilot's own theme has a different accent. The edition never imports `src/renderer`.
 */
export function ForgeloopMark({ size = 18, className }: { size?: number; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="38 30 180 180" aria-hidden="true" focusable="false">
      <path d="M174.28 72.85 A72 72 0 1 1 115.50 57.09" fill="none" stroke="#f08a46" strokeWidth="24" />
      <path d="M110.37 36.67 L135.2 53.6 L117.67 78.03 Z" fill="#f08a46" />
      <rect x="145.28" y="50.23" width="24" height="24" rx="4" transform="rotate(45 157.28 62.23)" fill="#f4f1ec" />
      <path d="M128 88 C131.5 116 140 124.5 168 128 C140 131.5 131.5 140 128 168 C124.5 140 116 131.5 88 128 C116 124.5 124.5 116 128 88 Z" fill="#ffb27a" />
    </svg>
  )
}
