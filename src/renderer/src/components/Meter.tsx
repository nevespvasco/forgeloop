import { meterLevel as levelOfRatio, type MeterLevel } from '@/lib/spend'

export type { MeterLevel }

/** At the limit is `over`, 80% and up is `warn`. One rule for every bar in the app (see `lib/spend`). */
export function meterLevel(ratio: number | undefined): MeterLevel {
  return ratio === undefined ? 'ok' : levelOfRatio(ratio)
}

const pct = (ratio: number | undefined): number => Math.min(100, Math.round((ratio ?? 0) * 100))

interface MeterProps {
  /** Accessible name: what is being measured. */
  label: string
  /** 0 to 1 (more than 1 is over the limit). `undefined` draws an empty bar. */
  ratio: number | undefined
  /** Defaults to the level of the ratio. Pass `neutral` for a bar that is not a limit (a share). */
  level?: MeterLevel | 'neutral'
  size?: 'sm' | 'md'
  /** Read out instead of the default "N% of the limit". */
  valueText?: string
  className?: string
}

/** A bar with `role="meter"`, coloured by how close it is to its limit. */
export function Meter({ label, ratio, level, size = 'md', valueText, className }: MeterProps) {
  const shown = level ?? meterLevel(ratio)
  return (
    <span
      className={`meter-bar meter-bar--${size}${className ? ` ${className}` : ''}`}
      data-level={shown}
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct(ratio)}
      aria-valuetext={valueText ?? `${Math.round((ratio ?? 0) * 100)}% of the limit`}
    >
      <span className="meter-bar__fill" style={{ width: `${pct(ratio)}%` }} />
    </span>
  )
}

/** The bar the budget and allowance rows use. */
export function Bar({ label, ratio, level }: { label: string; ratio: number | undefined; level?: MeterLevel }) {
  return <Meter label={label} ratio={ratio} level={level} />
}
