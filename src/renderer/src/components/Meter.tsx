const pct = (ratio: number | undefined): number => Math.min(100, Math.round((ratio ?? 0) * 100))

/** A bar with `role="meter"`; drawn by hand so its colour can follow the budget level in every browser. */
export function Bar({ label, ratio }: { label: string; ratio: number | undefined }) {
  return (
    <span className="budget__bar" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct(ratio)} aria-valuetext={`${Math.round((ratio ?? 0) * 100)}% of the limit`}>
      <span className="budget__fill" style={{ width: `${pct(ratio)}%` }} />
    </span>
  )
}
