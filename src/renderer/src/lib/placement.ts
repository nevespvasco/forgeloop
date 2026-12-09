export interface Box {
  left: number
  top: number
  width: number
  height: number
}

/**
 * Where a floating box goes beside a trigger: below it (or above when there is no room), starting at the trigger's left
 * edge, then nudged back inside the window. Pure, so the flip and the clamping can be tested.
 */
export function placeBelow(host: Box, box: { width: number; height: number }, viewport: { width: number; height: number }, gap = 8, margin = 8): { left: number; top: number } {
  let top = host.top + host.height + gap
  if (top + box.height > viewport.height - margin) top = host.top - gap - box.height
  const left = Math.min(Math.max(margin, host.left), Math.max(margin, viewport.width - box.width - margin))
  return { left, top: Math.min(Math.max(margin, top), Math.max(margin, viewport.height - box.height - margin)) }
}
