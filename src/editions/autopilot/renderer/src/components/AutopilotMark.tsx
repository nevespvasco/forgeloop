/**
 * The Autopilot mark, simplified for small sizes (the full artwork is build/autopilot/icon.svg): a loop that closes on itself
 * with no human gate, and the heading needle at its centre. Its colours are fixed teal, not the theme accent, so the app reads
 * as a different one from Forgeloop (orange) wherever the mark appears: the sidebar, the switch to the other app, the dock.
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
