import type { ReactNode } from 'react'
import { Tooltip as KitTooltip, TooltipProvider as KitTooltipProvider } from '@nevespvasco/dark-ui-kit'
import { shortcutText } from '@/lib/platform'

/** Delay before a tooltip opens on hover. Moving to a neighbouring control within a moment opens its tooltip at once. */
const DELAY_MS = 450

/** Once, at the root of the app: the kit's tooltips share their open delay through it. */
export function TooltipProvider({ children }: { children: ReactNode }) {
  return <KitTooltipProvider delayDuration={DELAY_MS}>{children}</KitTooltipProvider>
}

interface TooltipProps {
  label: string
  shortcut?: string
  side?: 'top' | 'bottom' | 'right'
  /** Let a long label wrap onto several lines (the "i" help next to a field). */
  wrap?: boolean
  children: ReactNode
}

/**
 * Tooltip shown on hover and keyboard focus, placed by the kit so it is never clipped by an `overflow` ancestor and
 * stays inside the window. The trigger must carry its own accessible name; the tooltip is announced as its description.
 * The host `span` makes any child a trigger (a disabled button, a component that does not forward refs).
 */
export function Tooltip({ label, shortcut, side = 'bottom', wrap, children }: TooltipProps) {
  return (
    <KitTooltip content={label} shortcut={shortcut ? shortcutText(shortcut) : undefined} side={side} variant="raised" wrap={wrap}>
      <span className="tooltip-host">{children}</span>
    </KitTooltip>
  )
}
