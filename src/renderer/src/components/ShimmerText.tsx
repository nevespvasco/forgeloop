import { ShimmerLoader } from 'aifactory-ui'

/** A label with a light band moving through it: a wait with no number to show ("Thinking"). Stills under reduced motion. */
export function ShimmerText({ children, className }: { children: string; className?: string }) {
  return <ShimmerLoader text={children} {...(className ? { className } : {})} />
}
