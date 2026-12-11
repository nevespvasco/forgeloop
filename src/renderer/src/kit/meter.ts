/** Props for the kit's `Meter` from a 0..n ratio of a limit: it fills to the ratio (capped at full) and reads as a percentage. */
export function ratioMeter(ratio: number | undefined): { value: number; max: number; valueText: string } {
  const r = ratio ?? 0
  return { value: Math.min(Math.max(r, 0), 1), max: 1, valueText: `${Math.round(r * 100)}% of the limit` }
}
