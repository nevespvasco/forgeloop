/** Keeps a pane width between its limits. Not-a-number falls back to `fallback`. */
export function clampWidth(value: number, min: number, max: number, fallback: number): number {
  const v = Number.isFinite(value) ? value : fallback
  return Math.round(Math.min(Math.max(v, min), Math.max(min, max)))
}

export function parseWidth(raw: string | null, min: number, max: number, fallback: number): number {
  if (raw === null) return fallback
  return clampWidth(Number(raw), min, max, fallback)
}
