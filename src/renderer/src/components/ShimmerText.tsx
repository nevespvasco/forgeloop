import type { ReactNode } from 'react'

/** A label with a light band moving through it: a wait with no number to show ("Thinking"). Stills under reduced motion. */
export function ShimmerText({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={className ? `shimmer-text ${className}` : 'shimmer-text'}>{children}</span>
}
