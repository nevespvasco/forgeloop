import type { MeterLevel } from '@/lib/spend'

/** A slim rounded meter. The fill scales instead of resizing, so it animates without layout work; the level sets its colour. */
export function MeterBar({ label, ratio, level }: { label: string; ratio: number | undefined; level: MeterLevel }) {
  const share = Math.min(1, Math.max(0, ratio ?? 0))
  return (
    <span className={`am am--${level}`} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)} aria-valuetext={`${Math.round((ratio ?? 0) * 100)}% used`}>
      <span className="am__fill" style={{ transform: `scaleX(${share})` }} />
    </span>
  )
}
