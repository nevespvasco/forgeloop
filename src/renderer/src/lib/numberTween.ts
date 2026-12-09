/** Value shown `progress` (0..1, already eased) of the way from `from` to `to`, rounded to `digits` places. */
export function tweenValue(from: number, to: number, progress: number, digits = 0): number {
  const p = Math.min(1, Math.max(0, progress))
  const factor = 10 ** digits
  return Math.round((from + (to - from) * p) * factor) / factor
}

export const easeOutCubic = (t: number): number => 1 - (1 - t) ** 3
