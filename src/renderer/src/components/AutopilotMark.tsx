/**
 * The mark of the other app, Forgeloop Autopilot, simplified for small sizes (full artwork: build/autopilot/icon.svg). Its
 * colours are fixed teal and not theme tokens, so it always reads as a different app from this orange one.
 */
export function AutopilotMark({ size = 18, className }: { size?: number; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="38 30 180 180" aria-hidden="true" focusable="false">
      <path d="M142.97 57.57 A72 72 0 1 1 94.2 64.43" fill="none" stroke="#2fd0b0" strokeWidth="24" />
      <path d="M80.4 48.6 L117.5 53.2 L97.3 84.6 Z" fill="#2fd0b0" />
      <path d="M128 86 L156 160 L128 144 L100 160 Z" fill="#a6f7e2" stroke="#a6f7e2" strokeWidth="6" strokeLinejoin="round" />
    </svg>
  )
}
