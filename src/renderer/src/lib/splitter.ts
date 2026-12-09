/** Keeps a pane width between its limits. Not-a-number falls back to `fallback`. */
export function clampWidth(value: number, min: number, max: number, fallback: number): number {
  const v = Number.isFinite(value) ? value : fallback
  return Math.round(Math.min(Math.max(v, min), Math.max(min, max)))
}

/** The width after a key press on the handle: arrows nudge by `step`, Home and End go to the limits. `undefined` for other keys. */
export function widthAfterKey(width: number, key: string, min: number, max: number, step = 24): number | undefined {
  switch (key) {
    case 'ArrowLeft':
      return clampWidth(width - step, min, max, width)
    case 'ArrowRight':
      return clampWidth(width + step, min, max, width)
    case 'Home':
      return min
    case 'End':
      return max
    default:
      return undefined
  }
}

export function parseWidth(raw: string | null, min: number, max: number, fallback: number): number {
  if (raw === null) return fallback
  return clampWidth(Number(raw), min, max, fallback)
}
